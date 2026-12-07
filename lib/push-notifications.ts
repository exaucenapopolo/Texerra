import { createHash, randomBytes } from "node:crypto";
import { Timestamp } from "firebase-admin/firestore";
import { firestoreDb, getAdminMessaging } from "./firebase-admin.js";
import { notificationDateKey, pushReceiptDocumentId } from "./user-communication-history.js";
export { pushReceiptDocumentId } from "./user-communication-history.js";
export interface UserPushPayload {title:string;body:string;url?:string;type?:string;tag?:string;orderId?:string;notificationId?:string;}
export interface UserPushResult {successCount:number;failureCount:number;receiptKey?:string;reason?:"user_missing"|"push_disabled"|"no_registered_device"|"all_devices_rejected";}
/** Envoie uniquement aux appareils explicitement enregistrés et autorisés. */
export async function sendUserPush(userId:string,payload:UserPushPayload):Promise<UserPushResult>{
 const userRef=firestoreDb.collection("users").doc(userId),userSnap=await userRef.get();
 if(!userSnap.exists)return{successCount:0,failureCount:0,reason:"user_missing"};
 if(userSnap.data()?.notificationPreferences?.pushEnabled!==true)return{successCount:0,failureCount:0,reason:"push_disabled"};
 const tokenSnap=await userRef.collection("pushTokens").get(),tokenDocs=tokenSnap.docs.filter(doc=>String(doc.data()?.token??"").length>20);
 if(!tokenDocs.length)return{successCount:0,failureCount:0,reason:"no_registered_device"};
 const receiptKey=randomBytes(24).toString("hex"),receiptRef=firestoreDb.collection("admin_push_receipts").doc(pushReceiptDocumentId(receiptKey));
 const now=new Date();
 await receiptRef.set({dateKey:notificationDateKey(now),notificationId:payload.notificationId??null,createdAt:now.toISOString(),
  expiresAt:Timestamp.fromDate(new Date(now.getTime()+14*86400000))});
 const data:Record<string,string>={title:String(payload.title).slice(0,120),body:String(payload.body).slice(0,500),
  url:payload.url||"/dashboard",type:payload.type||"general",tag:payload.tag||"texerra-"+Date.now(),receiptKey};
 if(payload.orderId)data.orderId=payload.orderId;if(payload.notificationId)data.notificationId=payload.notificationId;
 let successCount=0,failureCount=0;
 try{
  const messaging=getAdminMessaging();
  for(let start=0;start<tokenDocs.length;start+=500){
   const docs=tokenDocs.slice(start,start+500),response=await messaging.sendEachForMulticast({
    tokens:docs.map(doc=>String(doc.data().token)),data,webpush:{headers:{Urgency:"high"}},
   });
   successCount+=response.successCount;failureCount+=response.failureCount;
   const stale=docs.filter((_,index)=>{
    if(response.responses[index]?.success)return false;
    const code=response.responses[index]?.error?.code||"";
    return code==="messaging/registration-token-not-registered"||code==="messaging/invalid-registration-token";
   });
   if(stale.length){const batch=firestoreDb.batch();stale.forEach(doc=>batch.delete(doc.ref));await batch.commit();}
  }
 }catch(error){await receiptRef.delete().catch(()=>{});throw error;}
 if(!successCount){await receiptRef.delete().catch(()=>{});return{successCount,failureCount,reason:"all_devices_rejected"};}
 return{successCount,failureCount,receiptKey};
}
export function pushTokenDocumentId(token:string):string{return createHash("sha256").update(token).digest("hex");}
