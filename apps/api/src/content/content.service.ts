import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { CreatePageDto } from './dto/create-page.dto';
import { CreatePageRevisionDto } from './dto/create-page-revision.dto';
import { AcceptLegalDocumentDto } from './dto/accept-legal-document.dto';
import { CreateLegalDocumentDto } from './dto/create-legal-document.dto';
@Injectable()
export class ContentService {
  constructor(private readonly db: DatabaseService) {}
  async listAdmin() { return (await this.db.query<{id:string;slug:string;title:string;status:string;published_at:string|null;version:string}>(`SELECT p.id,p.slug,p.title,p.status,p.published_at,COALESCE(MAX(r.version),0)::text AS version FROM cms_pages p LEFT JOIN cms_page_revisions r ON r.page_id=p.id GROUP BY p.id ORDER BY p.updated_at DESC`)).rows; }
  async getAdminPage(pageId: string) { const result = await this.db.query<{id:string;slug:string;title:string;status:string;published_at:string|null;version:number;content:Record<string,unknown>}>(`SELECT p.id,p.slug,p.title,p.status,p.published_at,r.version,r.content FROM cms_pages p JOIN LATERAL (SELECT version,content FROM cms_page_revisions WHERE page_id=p.id ORDER BY version DESC LIMIT 1) r ON true WHERE p.id=$1`, [pageId]); if (!result.rowCount) throw new NotFoundException('İçerik bulunamadı'); return result.rows[0]; }
  async createPage(dto: CreatePageDto, actorId: string) {
    try { const page = await this.db.query<{ id: string }>('INSERT INTO cms_pages (slug,title) VALUES ($1,$2) RETURNING id', [dto.slug, dto.title]); await this.db.query('INSERT INTO cms_page_revisions (page_id,version,content,created_by) VALUES ($1,1,$2,$3)', [page.rows[0].id, JSON.stringify(dto.content), actorId]); return page.rows[0]; }
    catch (error: unknown) { if ((error as { code?: string }).code === '23505') throw new ConflictException('Page slug already exists'); throw error; }
  }
  async createRevision(pageId: string, dto: CreatePageRevisionDto, actorId: string) {
    return this.db.transaction(async (client) => {
      const page = await client.query<{ id: string }>('SELECT id FROM cms_pages WHERE id=$1 FOR UPDATE', [pageId]);
      if (!page.rowCount) throw new NotFoundException('Page not found');
      const revision = await client.query<{ id: string; version: number }>('INSERT INTO cms_page_revisions (page_id,version,content,created_by) SELECT $1,COALESCE(MAX(version),0)+1,$2,$3 FROM cms_page_revisions WHERE page_id=$1 RETURNING id,version', [pageId, JSON.stringify(dto.content), actorId]);
      await client.query('INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id) VALUES ($1,$2,$3,$4)', [actorId, 'cms.revision.created', 'cms_page', pageId]);
      return revision.rows[0];
    });
  }
  async publish(pageId: string) { const page = await this.db.query("UPDATE cms_pages SET status='PUBLISHED',published_at=now(),updated_at=now(),published_revision_id=(SELECT id FROM cms_page_revisions WHERE page_id=cms_pages.id ORDER BY version DESC LIMIT 1) WHERE id=$1 AND status IN ('DRAFT','REVIEW','APPROVED','PUBLISHED') AND EXISTS (SELECT 1 FROM cms_page_revisions WHERE page_id=cms_pages.id) RETURNING id,published_revision_id", [pageId]); if (!page.rowCount) throw new NotFoundException('Publishable page not found'); return page.rows[0]; }
  async getPublic(slug: string) { const page = await this.db.query<{ id: string; title: string; content: Record<string, unknown> }>("SELECT p.id,p.title,r.content FROM cms_pages p JOIN cms_page_revisions r ON r.id=p.published_revision_id WHERE p.slug=$1 AND p.status='PUBLISHED' LIMIT 1", [slug]); if (!page.rows[0]) throw new NotFoundException('Page not found'); return page.rows[0]; }
  async listPublicLegal() {
    return (await this.db.query<{ code: string; version: string; title: string; body: string; published_at: string }>("SELECT code,version,title,body,published_at FROM legal_documents WHERE is_active=true AND published_at IS NOT NULL AND code<>'bayilik-sozlesmesi' ORDER BY code, published_at DESC")).rows;
  }
  async listAdminLegal() {
    return (await this.db.query<{ id: string; code: string; version: string; title: string; is_active: boolean; published_at: string | null; acceptance_count: string }>("SELECT d.id,d.code,d.version,d.title,d.is_active,d.published_at,CASE WHEN d.code='bayilik-sozlesmesi' THEN d.body END AS dealer_body,COUNT(a.id)::text AS acceptance_count FROM legal_documents d LEFT JOIN legal_acceptances a ON a.document_id=d.id GROUP BY d.id ORDER BY d.code,d.published_at DESC NULLS LAST,d.created_at DESC")).rows;
  }
  async createLegal(dto: CreateLegalDocumentDto, actorId: string) {
    try {
      const created = await this.db.query<{ id: string; code: string; version: string }>('INSERT INTO legal_documents (code,version,title,body) VALUES ($1,$2,$3,$4) RETURNING id,code,version', [dto.code, dto.version, dto.title, dto.body]);
      await this.db.query('INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id) VALUES ($1,$2,$3,$4)', [actorId, 'legal.draft.created', 'legal_document', created.rows[0].id]);
      return created.rows[0];
    } catch (error: unknown) { if ((error as { code?: string }).code === '23505') throw new ConflictException('Bu kod ve sürüm zaten var'); throw error; }
  }
  async publishLegal(documentId: string, actorId: string) {
    return this.db.transaction(async (client) => {
      const document = await client.query<{ id: string; code: string; body:string }>('SELECT id,code,body FROM legal_documents WHERE id=$1 FOR UPDATE', [documentId]);
      if (!document.rowCount) throw new NotFoundException('Yasal doküman bulunamadı');
      if(document.rows[0].code==='bayilik-sozlesmesi'&&(!document.rows[0].body.trim()||/\[DOLDUR:/i.test(document.rows[0].body))){
        throw new ConflictException('Şirket bilgilerini tamamlayarak yeni bir sözleşme sürümü oluşturun.');
      }
      await client.query('UPDATE legal_documents SET is_active=false WHERE code=$1 AND is_active=true', [document.rows[0].code]);
      const published = await client.query<{ id: string; code: string; version: string }>('UPDATE legal_documents SET is_active=true,published_at=now() WHERE id=$1 RETURNING id,code,version', [documentId]);
      await client.query('INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id) VALUES ($1,$2,$3,$4)', [actorId, 'legal.published', 'legal_document', documentId]);
      return published.rows[0];
    });
  }
  async acceptLegal(code: string, dto: AcceptLegalDocumentDto, userId: string, ip?: string) {
    if(code==='bayilik-sozlesmesi')throw new NotFoundException('Bayilik sözleşmesi bayi panelinden onaylanır.');
    return this.db.transaction(async (client) => {
      const document = await client.query<{ id: string; code: string; version: string }>("SELECT id,code,version FROM legal_documents WHERE code=$1 AND version=$2 AND is_active=true AND published_at IS NOT NULL LIMIT 1", [code, dto.version]);
      if (!document.rowCount) throw new NotFoundException('Yayınlanmış yasal doküman bulunamadı');
      await client.query('INSERT INTO legal_acceptances (user_id,document_id,ip) VALUES ($1,$2,$3) ON CONFLICT (user_id,document_id) DO UPDATE SET accepted_at=now(),ip=EXCLUDED.ip', [userId, document.rows[0].id, ip ?? null]);
      await client.query('INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id) VALUES ($1,$2,$3,$4)', [userId, 'legal.accepted', 'legal_document', document.rows[0].id]);
      return { code: document.rows[0].code, version: document.rows[0].version, accepted: true };
    });
  }
}
