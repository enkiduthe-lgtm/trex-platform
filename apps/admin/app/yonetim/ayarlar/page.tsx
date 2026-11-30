"use client";
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { AdminNav } from "../../components/admin-nav";
import { SettingsWorkspace } from "./settings-workspace";
type Field={key:string;label:string;type:"text"|"number"|"boolean"};
const groups:Record<string,{title:string;fields:Field[]}>={
 genel:{title:"Genel Ayarlar",fields:[{key:"companyName",label:"Firma unvanı",type:"text"},{key:"supportEmail",label:"Destek e-postası",type:"text"},{key:"defaultCurrency",label:"Varsayılan para birimi",type:"text"}]},
 siparis:{title:"Sipariş Ayarları",fields:[{key:"minimumOrderAmount",label:"Minimum sipariş tutarı (TL)",type:"number"},{key:"guestCheckout",label:"Üyeliksiz alışverişe izin ver",type:"boolean"},{key:"orderNotes",label:"Sipariş notu alanını göster",type:"boolean"}]},
 iade:{title:"İade Ayarları",fields:[{key:"returnsEnabled",label:"Müşteriler iade talebi oluşturabilir",type:"boolean"},{key:"returnWindowDays",label:"İade süresi (gün)",type:"number"},{key:"autoApproveReturns",label:"İade taleplerini otomatik onayla",type:"boolean"}]},
 urun:{title:"Ürün Ayarları",fields:[{key:"hideOutOfStock",label:"Stokta olmayan ürünleri gizle",type:"boolean"},{key:"minimumStock",label:"Minimum stok uyarısı",type:"number"},{key:"searchByBarcode",label:"Barkod ile aramayı etkinleştir",type:"boolean"}]},
 musteri:{title:"Müşteri Ayarları",fields:[{key:"emailVerification",label:"E-posta doğrulaması iste",type:"boolean"},{key:"adminApproval",label:"Yeni üyeler için yönetici onayı",type:"boolean"},{key:"loyaltyEnabled",label:"Trex sadakat puanını etkinleştir",type:"boolean"}]},
 doviz:{title:"Döviz Kurları",fields:[{key:"manualUsdTry",label:"1 USD Kaç TL",type:"number"},{key:"manualEurTry",label:"1 EUR Kaç TL",type:"number"}]},
 bayi:{title:"Bayi Ayarları",fields:[{key:"dealerApproval",label:"Sadece onaylı bayiler giriş yapabilir",type:"boolean"},{key:"dealerMinimumOrder",label:"Bayi minimum sipariş tutarı (TL)",type:"number"},{key:"dealerPrices",label:"Bayilere özel fiyatları göster",type:"boolean"}]},
 xml:{title:"Bayi XML Ayarları",fields:[{key:"dealerXmlEnabled",label:"Bayi XML akışını etkinleştir",type:"boolean"},{key:"xmlProductLimit",label:"XML ürün limiti",type:"number"},{key:"xmlIncludeImages",label:"XML içinde ürün görsellerini göster",type:"boolean"}]},
 api:{title:"Bayi API Ayarları",fields:[{key:"dealerApiEnabled",label:"Bayi API erişimini etkinleştir",type:"boolean"},{key:"apiRateLimit",label:"Dakikalık API istek limiti",type:"number"}]},
 guvenlik:{title:"Güvenlik Ayarları",fields:[{key:"forceMfa",label:"Yöneticiler için iki aşamalı doğrulama zorunlu",type:"boolean"},{key:"sessionHours",label:"Oturum süresi (saat)",type:"number"}]},
 bakim:{title:"Bakım Modu",fields:[{key:"maintenanceMode",label:"Bakım modunu etkinleştir",type:"boolean"},{key:"maintenanceMessage",label:"Bakım mesajı",type:"text"}]},
 yonetici:{title:"Yönetici menü yetkileri",fields:[{key:"managerMenuORDERS",label:"Siparişler menüsünü göster",type:"boolean"},{key:"managerMenuSTOCK",label:"Stok menüsünü göster",type:"boolean"},{key:"managerMenuPRODUCTS",label:"Ürünler menüsünü göster",type:"boolean"},{key:"managerMenuMARKETPLACE",label:"Pazaryeri menüsünü göster",type:"boolean"},{key:"managerMenuCAMPAIGNS",label:"Kampanyalar menüsünü göster",type:"boolean"},{key:"managerMenuCUSTOMERS",label:"Müşteriler menüsünü göster",type:"boolean"},{key:"managerMenuDESIGN",label:"Tasarım menüsünü göster",type:"boolean"},{key:"managerMenuTOOLS",label:"Araçlar menüsünü göster",type:"boolean"}]}
};
const defaults:Record<string,unknown>={companyName:"TREX",defaultCurrency:"TRY",minimumOrderAmount:0,guestCheckout:true,orderNotes:true,returnsEnabled:true,returnWindowDays:14,autoApproveReturns:false,hideOutOfStock:false,minimumStock:5,searchByBarcode:true,emailVerification:false,adminApproval:false,loyaltyEnabled:true,dealerApproval:true,dealerMinimumOrder:0,dealerPrices:true,dealerXmlEnabled:false,xmlProductLimit:30000,xmlIncludeImages:true,dealerApiEnabled:false,apiRateLimit:60,forceMfa:false,sessionHours:12,maintenanceMode:false,maintenanceMessage:"Kısa süreli bakım çalışması yapıyoruz.",managerMenuORDERS:true,managerMenuSTOCK:true,managerMenuPRODUCTS:true,managerMenuMARKETPLACE:true,managerMenuCAMPAIGNS:true,managerMenuCUSTOMERS:true,managerMenuDESIGN:true,managerMenuTOOLS:true};
function SettingsContent(){const params=useSearchParams();const requested=params.get("tab")??"genel";const tab=Object.hasOwn(groups,requested)?requested:"genel";return <SettingsWorkspace tab={tab} groups={groups} defaults={defaults}/>;}

export default function SettingsPage(){return <Suspense fallback={<main><AdminNav/></main>}><SettingsContent/></Suspense>}
