importScripts("https://www.gstatic.com/firebasejs/12.13.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/12.13.0/firebase-messaging-compat.js");
const params=new URL(self.location.href).searchParams;
firebase.initializeApp({apiKey:params.get("apiKey")||"",authDomain:"texerra-d2506.firebaseapp.com",projectId:"texerra-d2506",
 storageBucket:"texerra-d2506.firebasestorage.app",messagingSenderId:"711713247381",appId:"1:711713247381:web:3c74d9207fa152d9f70b9c"});
async function reportPushReceipt(receiptKey,event){
 if(!receiptKey||!/^[a-f0-9]{48}$/.test(receiptKey))return;
 try{await fetch("/api/notifications/push-receipt",{method:"POST",headers:{"Content-Type":"application/json"},
  body:JSON.stringify({receiptKey,event}),keepalive:true});}catch{/* Le suivi ne bloque pas l'affichage. */}
}
const messaging=firebase.messaging();
messaging.onBackgroundMessage(payload=>{
 const data=payload.data||{};
 return self.registration.showNotification(data.title||"Texerra SMS",{body:data.body||"Une nouvelle information est disponible.",
  icon:"/logo-full.png",badge:"/logo-full.png",tag:data.tag||undefined,
  data:{url:data.url||"/dashboard",receiptKey:data.receiptKey||""}}).then(()=>reportPushReceipt(data.receiptKey,"received"));
});
self.addEventListener("notificationclick",event=>{
 event.notification.close();let target;
 try{target=new URL((event.notification.data&&event.notification.data.url)||"/dashboard",self.location.origin);
  if(target.origin!==self.location.origin)target=new URL("/dashboard",self.location.origin);}
 catch{target=new URL("/dashboard",self.location.origin);}
 event.waitUntil((async()=>{
  await reportPushReceipt(event.notification.data&&event.notification.data.receiptKey,"opened");
  const windows=await self.clients.matchAll({type:"window",includeUncontrolled:true});
  for(const client of windows){if(new URL(client.url).origin===self.location.origin){await client.navigate(target.href);return client.focus();}}
  return self.clients.openWindow(target.href);
 })());
});
