package com.itsheco.workhours;

import android.graphics.Color;
import android.os.Bundle;
import android.webkit.CookieManager;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);

        registerPlugin(WorkHoursApiPlugin.class);
        registerPlugin(WorkHoursBillingPlugin.class);
        registerPlugin(WorkHoursNotificationsPlugin.class);
        registerPlugin(WorkHoursAdMobPlugin.class);
        registerPlugin(WorkHoursFeedbackPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        android.view.View decorView = getWindow().getDecorView();
        decorView.setBackgroundColor(Color.rgb(12, 15, 20));
        getWindow().setStatusBarColor(Color.rgb(18, 100, 232));
        new WindowInsetsControllerCompat(getWindow(), decorView).setAppearanceLightStatusBars(false);
        ViewCompat.setOnApplyWindowInsetsListener(decorView, (view, windowInsets) -> {
            androidx.core.graphics.Insets systemBars = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            view.setPadding(systemBars.left, systemBars.top, systemBars.right, systemBars.bottom);
            return windowInsets;
        });
        ViewCompat.requestApplyInsets(decorView);

        WebView webView = getBridge().getWebView();
        webView.setBackgroundColor(Color.rgb(12, 15, 20));
        // Hide Android's viewport indicators without disabling touch scrolling.
        webView.setHorizontalScrollBarEnabled(false);
        webView.setVerticalScrollBarEnabled(false);
        // Stop the native edge stretch/bounce from moving the fixed app shell.
        webView.setOverScrollMode(android.view.View.OVER_SCROLL_NEVER);
        // Native API transport does not rely on third-party browser cookies.
        cookies.setAcceptThirdPartyCookies(webView, false);
    }

}
