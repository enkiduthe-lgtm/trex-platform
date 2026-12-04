import {ArasShippingProvider,ArasSubmissionUncertainException} from './aras-shipping.provider';
describe('Aras registration verification',()=>{
 const saved=process.env;const mock=jest.fn();
 const input={orderId:'abc-def',orderNumber:'2026-1',recipientName:'Test',phone:'05000000000',city:'BURSA',district:'NİLÜFER',addressLine:'Test',packageBarcode:'PKG-1'};
 const success='<s:Envelope><s:Body><SetOrderResponse><SetOrderResult><OrderResultInfo><ResultCode>0</ResultCode><ResultMessage>OK</ResultMessage></OrderResultInfo></SetOrderResult></SetOrderResponse></s:Body></s:Envelope>';
 const found=(ref='ABCDEF',barcode='PKG-1')=>`<s:Envelope><s:Body><GetOrderWithIntegrationCodeResponse><GetOrderWithIntegrationCodeResult><Order><IntegrationCode>${ref}</IntegrationCode><PieceDetails><PieceDetail><BarcodeNumber>${barcode}</BarcodeNumber></PieceDetail></PieceDetails></Order></GetOrderWithIntegrationCodeResult></GetOrderWithIntegrationCodeResponse></s:Body></s:Envelope>`;
 const reply=(xml:string)=>({ok:true,text:async()=>xml});
 const missing = '<s:Envelope><s:Body><GetOrderWithIntegrationCodeResponse><GetOrderWithIntegrationCodeResult/></GetOrderWithIntegrationCodeResponse></s:Body></s:Envelope>';
 beforeEach(()=>{process.env={...saved,ARAS_CUSTOMER_CODE:'c',ARAS_SET_ORDER_USERNAME:'u',ARAS_SET_ORDER_PASSWORD:'s',ARAS_SET_ORDER_ENDPOINT:'https://test.invalid'};global.fetch=mock as never;});afterEach(()=>{process.env=saved;mock.mockReset();});
 it('requires a matching remote order and barcode and never fabricates tracking', async () => {
   mock.mockResolvedValueOnce(reply(missing)).mockResolvedValueOnce(reply(success)).mockResolvedValueOnce(reply(found()));
   await expect(new ArasShippingProvider().createShipment(input)).resolves.toMatchObject({reference:'ABCDEF',trackingNumber:null,payload:{registrationVerified:true}});
   expect(mock.mock.calls.map(([, options]) => options.headers.SOAPAction)).toEqual([
     '"http://tempuri.org/GetOrderWithIntegrationCode"', '"http://tempuri.org/SetOrder"', '"http://tempuri.org/GetOrderWithIntegrationCode"',
   ]);
 });
 it.each([found('OTHER'),found('ABCDEF','WRONG')])('rejects mismatched remote data before sending', async xml => {
   mock.mockResolvedValueOnce(reply(xml));
   await expect(new ArasShippingProvider().createShipment(input)).rejects.toThrow('Eşleşmiyor');
   expect(mock).toHaveBeenCalledTimes(1);
 });
 it.each([
   '<Order xsi:nil="true"/>',
   '<Order><IntegrationCode/></Order>',
   '<Order><IntegrationCode>   </IntegrationCode></Order>',
 ])('does not treat an incomplete remote order as an absent registration', async order => {
   mock.mockResolvedValueOnce(reply(missing.replace('<GetOrderWithIntegrationCodeResult/>', `<GetOrderWithIntegrationCodeResult>${order}</GetOrderWithIntegrationCodeResult>`)));
   await expect(new ArasShippingProvider().createShipment(input)).rejects.toThrow('Yanıtında Entegrasyon Kodu Yok');
   expect(mock).toHaveBeenCalledTimes(1);
 });
 it('does not select one order from an ambiguous response or resubmit it', async () => {
   mock.mockResolvedValueOnce(reply(found().replace('</Order>', '</Order><Order><IntegrationCode>OTHER</IntegrationCode></Order>')));
   await expect(new ArasShippingProvider().createShipment(input)).rejects.toThrow('Birden Fazla Kayıt');
   expect(mock).toHaveBeenCalledTimes(1);
 });
 it.each([
   'Yetkilendirme hatası',
   '<ResultCode>403</ResultCode><ResultMessage>Yetki yok</ResultMessage>',
   '<Status>ServiceUnavailable</Status>',
   '<ResultMessage>Kayıt bulunamadı</ResultMessage><Order><IntegrationCode>ABCDEF</IntegrationCode></Order>',
 ])('blocks SetOrder when the lookup response is unknown or contradictory (%s)',async payload=>{
   const envelope=missing.replace('<GetOrderWithIntegrationCodeResult/>',`<GetOrderWithIntegrationCodeResult>${payload}</GetOrderWithIntegrationCodeResult>`);
   mock.mockResolvedValueOnce(reply(envelope));
   await expect(new ArasShippingProvider().createShipment(input)).rejects.toThrow('Yeni gönderim yapılmadı');
   expect(mock).toHaveBeenCalledTimes(1);
 });
 it.each([
   'Kayıt Bulunamadı.',
   '<ResultMessage>Kayıt bulunamadı</ResultMessage>',
   '<Order><IntegrationCode>ABCDEF Kayıt Bulunamadı..</IntegrationCode></Order>',
 ])('recognizes a confirmed absence (%s)',async payload=>{
   const envelope=missing.replace('<GetOrderWithIntegrationCodeResult/>',`<GetOrderWithIntegrationCodeResult>${payload}</GetOrderWithIntegrationCodeResult>`);
   mock.mockResolvedValueOnce(reply(envelope));
   await expect(new ArasShippingProvider().verifyRegisteredShipment('ABCDEF','PKG-1')).resolves.toBe(false);
   expect(mock).toHaveBeenCalledTimes(1);
 });
 it('rejects a missing local integration code before calling Aras', async () => {
   await expect(new ArasShippingProvider().verifyRegisteredShipment(' ', 'PKG-1')).rejects.toThrow('Entegrasyon Kodu Eksik');
   expect(mock).not.toHaveBeenCalled();
 });
 it('rejects a success code outside the SetOrder response', async () => {
   mock.mockResolvedValueOnce(reply(missing)).mockResolvedValueOnce(reply('<ResultCode>0</ResultCode>'));
   await expect(new ArasShippingProvider().createShipment(input)).rejects.toThrow(ArasSubmissionUncertainException);
   expect(mock).toHaveBeenCalledTimes(2);
 });
 it('does not report success when the remote result is empty', async () => {
   mock.mockResolvedValueOnce(reply(missing)).mockResolvedValueOnce(reply(success)).mockResolvedValueOnce(reply(missing));
   await expect(new ArasShippingProvider().createShipment(input)).rejects.toThrow(ArasSubmissionUncertainException);
 });
 it('recovers a shipment after an interrupted response without submitting it again', async () => {
   mock.mockResolvedValueOnce(reply(missing)).mockRejectedValueOnce(new Error('Connection reset')).mockResolvedValueOnce(reply(found()));
   const provider = new ArasShippingProvider();
   await expect(provider.createShipment(input)).rejects.toThrow(ArasSubmissionUncertainException);
   await expect(provider.createShipment(input)).resolves.toMatchObject({reference:'ABCDEF',payload:{registrationVerified:true}});
   expect(mock.mock.calls.filter(([, options]) => options.headers.SOAPAction.includes('/SetOrder'))).toHaveLength(1);
 });
});
