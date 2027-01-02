// The store edition never opens Paddle. Prices come directly from Google Play.
(() => {
  if(!window.Capacitor?.isNativePlatform?.()||location.origin!=="https://localhost")return;
  const tr=(key,fallback)=>window.WorkHoursI18n?.translate?.(key,fallback)||fallback;
  const plugin=window.Capacitor.Plugins?.WorkHoursBilling;
  const request=async (route,body)=>{
    const response=await fetch("/api/account/play-billing-"+route,body?{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}:{cache:"no-store"});
    const result=await response.json();
    if(!response.ok)throw new Error(result.error||"PLAY_UNAVAILABLE");
    return result;
  };
  function setup(button,message){
    const restore=document.createElement("button");
    restore.type="button";restore.className="primary-btn license-purchase-btn";
    restore.style.marginBottom="8px";restore.textContent=tr("play.restore","استعادة المشتريات");
    button.after(restore);
    let busy=false;
    const setMessage=(key,fallback)=>{if(message){message.hidden=false;message.textContent=tr(key,fallback);}};
    const config=async()=>{
      const value=await request("config");
      if(!value.enabled||value.productId!=="work_hours_lifetime"||!plugin)throw new Error("PLAY_UNAVAILABLE");
      return value;
    };
    async function showPrice(){
      try{
        await config();
        const product=await plugin.getProduct();
        if(product.productId!=="work_hours_lifetime")throw new Error("PLAY_UNAVAILABLE");
        button.textContent=tr("license.purchase","شراء الترخيص مدى الحياة")+" — "+product.price;
        button.disabled=false;
      }catch{button.disabled=true;}
    }
    async function restoreOwned(explicit=false){
      if(busy)return;busy=true;restore.disabled=true;button.disabled=true;
      try{
        await config();
        const {purchases=[]}=await plugin.owned();
        let count=0,pending=false,notAcknowledged=false;
        for(const p of purchases){
          if(p.pending){pending=true;continue;}
          if(!p.token)continue;
          try{
            const result=await request("claim",{purchaseToken:p.token});
            if(result.granted){count++;notAcknowledged ||= !result.acknowledged;}
          }catch{if(explicit)setMessage("play.verifyFailed","تعذر التحقق من الشراء لهذا الحساب.");}
        }
        if(count){
          await window.WorkHoursLicense?.refresh?.();
          setMessage(notAcknowledged?"play.retryAck":"play.restored",notAcknowledged?"تم التفعيل. ستتم إعادة تأكيد الشراء عند فتح التطبيق.":"تم التحقق من الشراء وتفعيل الترخيص.");
        }else if(pending)setMessage("play.pending","الدفع قيد الانتظار. لن يتم تفعيل الترخيص قبل اكتماله.");
        else if(explicit&&!purchases.length)setMessage("play.noPurchases","لم يتم العثور على مشتريات لهذا الحساب في Google Play.");
      }catch{if(explicit)setMessage("play.unavailable","الشراء عبر Google Play غير متاح حاليًا.");}
      finally{busy=false;restore.disabled=false;await showPrice();}
    }
    button.disabled=true;
    restore.addEventListener("click",()=>restoreOwned(true));
    button.addEventListener("click",async()=>{
      if(busy)return;busy=true;button.disabled=true;restore.disabled=true;
      try{
        const settings=await config();
        const result=await plugin.purchase({accountKey:settings.accountKey});
        if(result.code===7){busy=false;await restoreOwned(true);}
        else if(result.code!==0&&result.code!==1)setMessage("play.unavailable","الشراء عبر Google Play غير متاح حاليًا.");
      }catch{setMessage("play.unavailable","الشراء عبر Google Play غير متاح حاليًا.");}
      finally{busy=false;restore.disabled=false;await showPrice();}
    });
    try{plugin?.addListener?.("purchaseUpdated",event=>{if(event.code===0||event.code===7)restoreOwned(true);else if(event.code!==1)setMessage("play.unavailable","الشراء عبر Google Play غير متاح حاليًا.");});}catch{}
    let lastAttempt=0;
    function onResume(){
      if(document.visibilityState!=="visible"||Date.now()-lastAttempt<30000)return;
      lastAttempt=Date.now();restoreOwned(false);
    }
    window.addEventListener("workhours:login-complete",()=>{lastAttempt=0;onResume();});
    document.addEventListener("visibilitychange",onResume);
    window.addEventListener("online",onResume);
    window.setInterval(()=>{if(document.visibilityState==="visible")onResume();},120000);
    showPrice();onResume();
  }
  window.WorkHoursPlayBilling={setup};
})();
