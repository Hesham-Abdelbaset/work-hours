package com.itsheco.workhours;

import android.webkit.CookieManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.net.ssl.HttpsURLConnection;

@CapacitorPlugin(name="WorkHoursApi")
public class WorkHoursApiPlugin extends Plugin {
    private static final String ORIGIN="https://workhours.itsheco.com";
    private final ExecutorService executor=Executors.newSingleThreadExecutor();
    private static final int LIMIT=4*1024*1024;

    @PluginMethod public void request(PluginCall call) {
        getActivity().runOnUiThread(()->{
            try {
                URI local=URI.create(getBridge().getWebView().getUrl());
                if(!"https".equals(local.getScheme())||!"localhost".equals(local.getHost())||local.getPort()!=-1){
                    call.reject("Packaged app required");return;
                }
                executor.execute(()->perform(call));
            }catch(Exception e){call.reject("Packaged app required");}
        });
    }
    private void perform(PluginCall call) {
        HttpsURLConnection con=null;
        try {
            String path=call.getString("path","");
            String method=call.getString("method","GET");
            String body=call.getString("body","");
            // Reject traversal, alternate hosts, fragments, encoded paths and admin routes.
            URI uri=URI.create(path);
            String raw=uri.getRawPath();
            if(uri.isAbsolute()||uri.getRawAuthority()!=null||uri.getRawFragment()!=null||raw==null||
               !raw.matches("/api/(account|license|backup|reminders)(/[A-Za-z0-9_-]+)*")||
               !("GET".equals(method)||"POST".equals(method))||body.getBytes(StandardCharsets.UTF_8).length>LIMIT){
                call.reject("Unsupported API request");return;
            }
            URL url=new URL(ORIGIN+path);
            con=(HttpsURLConnection)url.openConnection();
            con.setInstanceFollowRedirects(false);
            con.setConnectTimeout(12000);con.setReadTimeout(18000);
            con.setRequestMethod(method);
            con.setRequestProperty("Accept","application/json");
            con.setRequestProperty("Origin",ORIGIN);
            con.setRequestProperty("Cache-Control","no-store");
            CookieManager cm=CookieManager.getInstance();
            String cookies=cm.getCookie(ORIGIN);
            // Only the app's HttpOnly session cookie is forwarded. Never expose it to JS.
            if(cookies!=null)for(String part:cookies.split(";")) {
                String value=part.trim();
                if(value.matches("wh_account_session=[a-f0-9]{64}")){con.setRequestProperty("Cookie",value);break;}
            }
            if("POST".equals(method)){
                con.setDoOutput(true);con.setRequestProperty("Content-Type","application/json");
                byte[] bytes=body.getBytes(StandardCharsets.UTF_8);
                con.setFixedLengthStreamingMode(bytes.length);
                try(java.io.OutputStream stream=con.getOutputStream()){stream.write(bytes);}
            }
            int status=con.getResponseCode();
            if(status>=300&&status<400){call.reject("Redirect rejected");return;}
            for(java.util.Map.Entry<String,List<String>> header:con.getHeaderFields().entrySet()){
                if("set-cookie".equalsIgnoreCase(header.getKey()))for(String cookie:header.getValue()){
                    if(cookie.startsWith("wh_account_session=")){cm.setCookie(ORIGIN,cookie);cm.flush();}
                }
            }
            InputStream stream=status>=400?con.getErrorStream():con.getInputStream();
            ByteArrayOutputStream bytes=new ByteArrayOutputStream();
            if(stream!=null)try(InputStream in=stream){
                byte[] buf=new byte[8192];int count;
                while((count=in.read(buf))!=-1){if(bytes.size()+count>LIMIT)throw new IllegalStateException("Response too large");bytes.write(buf,0,count);}
            }
            JSObject result=new JSObject();result.put("status",status);result.put("body",bytes.toString("UTF-8"));
            call.resolve(result);
        }catch(Exception e){call.reject("Secure API connection failed");}
        finally{if(con!=null)con.disconnect();}
    }
}
