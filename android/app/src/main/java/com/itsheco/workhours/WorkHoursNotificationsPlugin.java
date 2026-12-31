package com.itsheco.workhours;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/** Android-native notification permission and test delivery. No background
 * account schedules are persisted until the cloud-account lifecycle is wired. */
@CapacitorPlugin(name = "WorkHoursNotifications", permissions = {
    @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
})
public class WorkHoursNotificationsPlugin extends Plugin {
    private static final String CHANNEL_ID = "work_hours_reminders";

    private NotificationManager manager() {
        return (NotificationManager)getContext().getSystemService(Context.NOTIFICATION_SERVICE);
    }

    private boolean runtimeGranted() {
        return Build.VERSION.SDK_INT < 33 || getPermissionState("notifications") == PermissionState.GRANTED;
    }

    private boolean permitted() {
        NotificationManager service = manager();
        if (service == null || !runtimeGranted() || !service.areNotificationsEnabled()) return false;
        NotificationChannel channel = service.getNotificationChannel(CHANNEL_ID);
        return channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    private void report(PluginCall call) {
        JSObject response = new JSObject();
        response.put("granted", permitted());
        response.put("runtimeGranted", runtimeGranted());
        call.resolve(response);
    }

    @PluginMethod
    public void status(PluginCall call) {
        report(call);
    }

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33 || runtimeGranted()) report(call);
        else requestPermissionForAlias("notifications", call, "notificationPermissionCallback");
    }

    @PermissionCallback
    private void notificationPermissionCallback(PluginCall call) {
        report(call);
    }

    @PluginMethod
    public void sendTest(PluginCall call) {
        if (!permitted()) {
            call.reject("Notification permission is not granted", "NOTIFICATION_PERMISSION");
            return;
        }
        String title = call.getString("title", "");
        String body = call.getString("body", "");
        if (title.trim().isEmpty() || body.trim().isEmpty() || title.length() > 100 || body.length() > 300) {
            call.reject("Invalid notification content");
            return;
        }
        NotificationManager service = manager();
        NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "Work Hours reminders",
            NotificationManager.IMPORTANCE_DEFAULT);
        service.createNotificationChannel(channel);
        Intent intent = new Intent(getContext(), MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent open = PendingIntent.getActivity(getContext(), 8101, intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new Notification.Builder(getContext(), CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title).setContentText(body)
            .setStyle(new Notification.BigTextStyle().bigText(body))
            .setContentIntent(open).setAutoCancel(true).build();
        try {
            service.notify(8101, notification);
            JSObject result = new JSObject();
            result.put("submitted", true);
            call.resolve(result);
        } catch (SecurityException ex) {
            call.reject("Notification permission changed", "NOTIFICATION_PERMISSION");
        }
    }
}
