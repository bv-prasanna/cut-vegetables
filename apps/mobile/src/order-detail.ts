export type OrderLineInput={grams:number|string;line_total_paise:number|string;price_paise_per_kg:number|string;sku:string};
export function orderDetailTotals(detail:{subtotal_paise:number|string;delivery_fee_paise:number|string;discount_paise:number|string;total_paise:number|string;items:OrderLineInput[]}){
 const values=[detail.subtotal_paise,detail.delivery_fee_paise,detail.discount_paise,detail.total_paise,...detail.items.flatMap(i=>[i.grams,i.line_total_paise,i.price_paise_per_kg])].map(Number);
 if(values.some(v=>!Number.isFinite(v)||v<0))throw new Error('Invalid order detail amounts');
 return {subtotal:values[0],delivery:values[1],discount:values[2],total:values[3],lineCount:detail.items.length,totalGrams:detail.items.reduce((sum,item)=>sum+Number(item.grams),0)};
}

export function canCancelCustomerOrder(state:string,roles:string[]){
 return state==='CONFIRMED'&&roles.some(role=>['SUPERADMIN','CUSTOMER_ADMIN','CUSTOMER_BUYER'].includes(role));
}
