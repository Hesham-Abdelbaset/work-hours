package com.itsheco.workhours;

import android.os.Build;
import android.view.HapticFeedbackConstants;
import android.view.View;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Brief native confirmation; respects the device's haptic preference. */
@CapacitorPlugin(name = "WorkHoursFeedback")
public class WorkHoursFeedbackPlugin extends Plugin {
    @PluginMethod
    public void saved(PluginCall call) {
        if (getActivity() == null) {
            JSObject result = new JSObject();
            result.put("performed", false);
            call.resolve(result);
            return;
        }
        getActivity().runOnUiThread(() -> {
            boolean performed = false;
            try {
                View view = getActivity().getWindow().getDecorView();
                int feedback = Build.VERSION.SDK_INT >= 30
                    ? HapticFeedbackConstants.CONFIRM : HapticFeedbackConstants.VIRTUAL_KEY;
                performed = view.performHapticFeedback(feedback);
            } catch (RuntimeException ignored) {
                // Haptics are optional and must never affect a confirmed save.
            }
            JSObject result = new JSObject();
            result.put("performed", performed);
            call.resolve(result);
        });
    }
}
