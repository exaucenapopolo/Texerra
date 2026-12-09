import { createHash } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { firestoreDb } from "./firebase-admin.js";

export type UserCommunicationChannel = "email" | "push" | "in_app" | "whatsapp";
export type UserCommunicationStatus = "sent" | "failed" | "read" | "unread" | "opened" | "initiated";
export interface UserCommunicationEntry {
  channel: UserCommunicationChannel; status: UserCommunicationStatus;
  source?: "automatic" | "manual"; subject: string; message?: string;
  recipient?: string; recipientName?: string; templateId?: string; eventKey?: string;
  notificationId?: string; orderId?: string; topupId?: string;
  providerMessageId?: string | null; pushSuccessCount?: number; pushFailureCount?: number; deliveryReason?: string;
  pushReceiptKey?: string; duplicateOverride?: boolean; createdAt?: string;
}
export function notificationDateKey(date: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Douala",year:"numeric",month:"2-digit",day:"2-digit"}).format(date);
}
function communicationDocumentId(userId:string,eventKey:string):string {
  return createHash("sha256").update(userId+":"+eventKey).digest("hex");
}
export function pushReceiptDocumentId(receiptKey:string):string {
  return createHash("sha256").update(receiptKey).digest("hex");
}
type CountableEntry={channel?:string;status?:string;source?:string;pushSuccessCount?:number;pushFailureCount?:number};
function addEntryDelta(target:Record<string,number>,entry:CountableEntry|null|undefined,sign:number){
  if(!entry||!["sent","failed"].includes(String(entry.status)))return;
  const channel=String(entry.channel??"");
  if(!["email","push","in_app"].includes(channel))return;
  const prefix=channel==="in_app"?"inApp":channel;
  const status=entry.status==="sent"?"Sent":"Failed";
  const source=entry.source==="manual"?"Manual":"Automatic";
  const key=prefix+status;
  target[key]=(target[key]??0)+sign;target[key+source]=(target[key+source]??0)+sign;
  if(channel==="push"){
    target.pushAcceptedDevices=(target.pushAcceptedDevices??0)+sign*Math.max(0,Number(entry.pushSuccessCount??0));
    target.pushFailedDevices=(target.pushFailedDevices??0)+sign*Math.max(0,Number(entry.pushFailureCount??0));
  }
}

/** Journal global et agrégat quotidien mis à jour dans une même transaction. */

export interface GlobalEmailCommunicationEntry {
  status: "sent" | "failed";
  source?: "automatic" | "manual";
  templateId?: string;
  subject: string;
  message?: string;
  recipient: string;
  recipientName?: string;
  recipientType?: string;
  recipientId?: string;
  providerMessageId?: string | null;
  createdAt?: string;
}

/**
 * Journalise aussi les e-mails opérationnels adressés à l'équipe ou à un
 * destinataire qui ne possède pas de compte utilisateur Texerra.
 */
export async function recordGlobalEmailCommunication(entry: GlobalEmailCommunicationEntry): Promise<string> {
  const createdAt = entry.createdAt ?? new Date().toISOString();
  const parsed = new Date(createdAt);
  const dateKey = notificationDateKey(Number.isNaN(parsed.getTime()) ? new Date() : parsed);
  const source = entry.source ?? "automatic";
  const ref = firestoreDb.collection("admin_contact_logs").doc();
  const statsRef = firestoreDb.collection("admin_notification_daily_stats").doc(dateKey);
  const record = {
    channel: "email",
    status: entry.status,
    source,
    templateId: String(entry.templateId ?? "system_email").slice(0, 80),
    subject: String(entry.subject ?? "").slice(0, 180),
    message: String(entry.message ?? "").slice(0, 12000),
    recipient: String(entry.recipient ?? ""),
    recipientName: String(entry.recipientName ?? ""),
    ...(entry.recipientType ? { recipientType: String(entry.recipientType).slice(0, 40) } : {}),
    ...(entry.recipientId ? { recipientId: String(entry.recipientId) } : {}),
    ...(entry.providerMessageId ? { resendId: entry.providerMessageId } : {}),
    createdAt,
    dateKey,
  };
  const statusPrefix = entry.status === "sent" ? "emailSent" : "emailFailed";
  const sourceSuffix = source === "manual" ? "Manual" : "Automatic";

  await firestoreDb.runTransaction(async transaction => {
    transaction.create(ref, record);
    transaction.set(statsRef, {
      [statusPrefix]: FieldValue.increment(1),
      [statusPrefix + sourceSuffix]: FieldValue.increment(1),
      updatedAt: createdAt,
    }, { merge: true });
  });

  return ref.id;
}

export async function recordUserCommunication(userId:string,entry:UserCommunicationEntry):Promise<string>{
  if(!userId)throw new Error("Identifiant utilisateur manquant pour l’historique de communication.");
  const userRef=firestoreDb.collection("users").doc(userId),history=userRef.collection("contactHistory");
  const ref=entry.eventKey?history.doc(communicationDocumentId(userId,entry.eventKey)):history.doc();
  const createdAt=entry.createdAt??new Date().toISOString(),parsed=new Date(createdAt);
  const dateKey=notificationDateKey(Number.isNaN(parsed.getTime())?new Date():parsed);
  const receiptId=entry.pushReceiptKey?pushReceiptDocumentId(entry.pushReceiptKey):null;
  const receiptRef=receiptId?firestoreDb.collection("admin_push_receipts").doc(receiptId):null;
  const notificationRef=entry.notificationId?userRef.collection("notifications").doc(entry.notificationId):null;
  const globalRef=firestoreDb.collection("admin_contact_logs").doc(ref.id);
  const statsRef=firestoreDb.collection("admin_notification_daily_stats").doc(dateKey);
  const record={
    channel:entry.channel,status:entry.status,source:entry.source??"automatic",
    templateId:String(entry.templateId??"automatic").slice(0,80),
    subject:String(entry.subject??"").slice(0,180),message:String(entry.message??"").slice(0,12000),
    recipient:String(entry.recipient??""),recipientName:String(entry.recipientName??""),
    ...(entry.notificationId?{notificationId:entry.notificationId}:{}),
    ...(entry.orderId?{orderId:entry.orderId}:{}),...(entry.topupId?{topupId:entry.topupId}:{}),
    ...(entry.providerMessageId?{resendId:entry.providerMessageId}:{}),
    ...(entry.duplicateOverride?{duplicateOverride:true}:{}),...(entry.deliveryReason?{deliveryReason:String(entry.deliveryReason).slice(0,180)}:{}),...(receiptId?{pushReceiptId:receiptId}:{}),
    ...(entry.pushSuccessCount!==undefined?{pushSuccessCount:entry.pushSuccessCount}:{}),
    ...(entry.pushFailureCount!==undefined?{pushFailureCount:entry.pushFailureCount}:{}),
    createdAt,dateKey,userId,
  };
  await firestoreDb.runTransaction(async(transaction)=>{
    const reads=[transaction.get(globalRef)];
    if(receiptRef)reads.push(transaction.get(receiptRef));
    if(notificationRef)reads.push(transaction.get(notificationRef));
    const snaps=await Promise.all(reads);
    const previous=snaps[0].exists?snaps[0].data() as CountableEntry:null;
    const receiptSnap=receiptRef?snaps[1]:null;
    const notificationSnap=notificationRef?snaps[receiptRef?2:1]:null;
    const receiptData=receiptSnap?.exists?receiptSnap.data():null;
    const finalRecord={
      ...record,
      ...(receiptData?.receivedAt?{pushReceivedAt:receiptData.receivedAt}:{}),
      ...(receiptData?.openedAt?{pushOpenedAt:receiptData.openedAt}:{}),
    };
    const deltas:Record<string,number>={};
    addEntryDelta(deltas,previous,-1);addEntryDelta(deltas,record,1);
    const increments:Record<string,unknown>={updatedAt:createdAt};
    Object.entries(deltas).forEach(([key,value])=>{if(value)increments[key]=FieldValue.increment(value);});
    transaction.set(ref,finalRecord,{merge:true});transaction.set(globalRef,finalRecord,{merge:true});
    if(Object.keys(increments).length>1)transaction.set(statsRef,increments,{merge:true});
    if(notificationRef&&notificationSnap?.exists)transaction.update(notificationRef,{communicationLogIds:FieldValue.arrayUnion(ref.id)});
    if(receiptRef&&receiptSnap)transaction.set(receiptRef,{
      logId:ref.id,userId,notificationId:entry.notificationId??null,dateKey,updatedAt:createdAt,
      ...(receiptSnap.exists?{}:{createdAt,expiresAt:Timestamp.fromDate(new Date(Date.now()+14*86400000))}),
    },{merge:true});
  });
  return ref.id;
}
