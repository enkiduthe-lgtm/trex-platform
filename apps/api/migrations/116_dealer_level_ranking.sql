-- Keep dealer links, level codes, price rows and historical orders unchanged.
DO $$
DECLARE ids uuid[]; slots integer[]; top_slot integer;
BEGIN
 LOCK TABLE dealer_levels IN SHARE ROW EXCLUSIVE MODE;
 SELECT array_agg(sort_order ORDER BY sort_order) INTO slots FROM dealer_levels WHERE is_active;
 IF cardinality(slots) IS DISTINCT FROM 3 THEN
   RAISE EXCEPTION 'Expected three active dealer levels';
 END IF;
 SELECT max(sort_order) INTO top_slot FROM dealer_levels;
 WITH prices AS (
   SELECT DISTINCT ON (p.product_id,p.dealer_level_id) p.product_id,p.dealer_level_id,p.amount
   FROM product_prices p JOIN dealer_levels l ON l.id=p.dealer_level_id AND l.is_active
   JOIN products pr ON pr.id=p.product_id AND pr.status='ACTIVE'
   WHERE p.scope='DEALER_LEVEL' AND p.currency='TRY' AND p.pack_size=1 AND p.starts_at<=now()
     AND (p.ends_at IS NULL OR p.ends_at>now())
   ORDER BY p.product_id,p.dealer_level_id,p.starts_at DESC,p.id DESC
 ), basket AS (
   SELECT dealer_level_id,sum(amount) cost FROM prices
   WHERE product_id IN (SELECT product_id FROM prices GROUP BY product_id HAVING count(*)=3)
   GROUP BY dealer_level_id
 )
 SELECT array_agg(l.id ORDER BY b.cost DESC,
   CASE WHEN lower(trim(l.name)) IN ('platinum','platin') THEN 3
        WHEN lower(trim(l.name)) IN ('standart','standard') THEN 1 ELSE 2 END,
   l.sort_order) INTO ids FROM dealer_levels l LEFT JOIN basket b ON b.dealer_level_id=l.id WHERE l.is_active;
 FOR i IN 1..3 LOOP
   UPDATE dealer_levels SET sort_order=top_slot+i WHERE id=ids[i];
 END LOOP;
 FOR i IN 1..3 LOOP
   UPDATE dealer_levels SET name=(ARRAY['Standart','Gold','Platinum'])[i],sort_order=slots[i] WHERE id=ids[i];
 END LOOP;
END $$;
