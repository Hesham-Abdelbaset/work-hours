// Route only the bundled Android app's local API requests through the fixed
// HTTPS native transport. Browser and Preview retain their normal fetch.
(function(){
  const cap=window.Capacitor;
  if(location.origin!=="https://localhost"||!cap?.isNativePlatform?.())return;
  const original=window.fetch.bind(window);
  window.fetch=async function(input,init){
    const url=new URL(input instanceof Request?input.url:String(input),location.href);
    if(url.origin!==location.origin||!url.pathname.startsWith("/api/"))return original(input,init);
    const request=new Request(url.href,input instanceof Request?input:init);
    const plugin=cap.Plugins?.WorkHoursApi;
    if(!plugin?.request)throw new TypeError("Native API unavailable");
    const signal=init?.signal||request.signal;
    if(signal?.aborted)throw new DOMException("Aborted","AbortError");
    const body=request.method==="GET"?"":await request.text();
    const pending=plugin.request({path:url.pathname+url.search,method:request.method,body});
    let listener;
    try{
      const result=await (signal?Promise.race([pending,new Promise((_,reject)=>{
        listener=()=>reject(new DOMException("Aborted","AbortError"));
        signal.addEventListener("abort",listener,{once:true});
      })]):pending);
      return new Response([204,205,304].includes(result.status)?null:result.body,{status:result.status,headers:{"content-type":"application/json","cache-control":"no-store"}});
    }finally{if(listener)signal.removeEventListener("abort",listener);}
  };
})();
