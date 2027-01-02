package com.shenss.rliven;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;

public final class AndroidDevice {
    private final Context context;
    private Integer savedOrientation;
    private Integer savedVisibility;

    public AndroidDevice(Context context) {
        this.context = context;
    }

    public int brightness() {
        return Settings.System.getInt(context.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS, 128);
    }

    public boolean automaticBrightness() {
        return Settings.System.getInt(context.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS_MODE,
                Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL) == Settings.System.SCREEN_BRIGHTNESS_MODE_AUTOMATIC;
    }

    public void setWindowBrightness(Activity activity, float brightness) {
        Window window = activity.getWindow();
        if (window == null) return;
        WindowManager.LayoutParams attributes = window.getAttributes();
        attributes.screenBrightness = brightness < 0 ? WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE : brightness;
        window.setAttributes(attributes);
    }

    public boolean canWriteBrightness() {
        return Settings.System.canWrite(context);
    }

    public boolean setBrightness(int value) {
        return canWriteBrightness() && Settings.System.putInt(
                context.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS, value);
    }

    public void requestBrightnessAccess(Activity activity) {
        Uri uri = Uri.fromParts("package", activity.getPackageName(), null);
        activity.startActivity(new Intent(Settings.ACTION_MANAGE_WRITE_SETTINGS, uri));
    }

    private AudioManager audio() {
        return context.getSystemService(AudioManager.class);
    }

    public int maxVolume() {
        return audio().getStreamMaxVolume(AudioManager.STREAM_MUSIC);
    }

    public int volume() {
        return audio().getStreamVolume(AudioManager.STREAM_MUSIC);
    }

    public void setVolume(int value) {
        audio().setStreamVolume(AudioManager.STREAM_MUSIC, value, 0);
    }

    public boolean setAwake(Activity activity, boolean awake) {
        Window window = activity.getWindow();
        if (window == null) return false;
        int flag = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON;
        if (awake) window.addFlags(flag);
        else window.clearFlags(flag);
        return true;
    }

    @SuppressWarnings("deprecation")
    public void setFullscreen(Activity activity, String mode) {
        boolean portrait = "portrait".equals(mode);
        boolean fullscreen = portrait || "landscape".equals(mode);
        Window window = activity.getWindow();
        View decor = window != null && Build.VERSION.SDK_INT < 30 ? window.getDecorView() : null;
        if (fullscreen) {
            if (savedOrientation == null) {
                savedOrientation = activity.getRequestedOrientation();
                if (decor != null) savedVisibility = decor.getSystemUiVisibility();
            }
            activity.setRequestedOrientation(portrait ? ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
                    : ActivityInfo.SCREEN_ORIENTATION_USER_LANDSCAPE);
        } else {
            activity.setRequestedOrientation(savedOrientation != null ? savedOrientation
                    : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
            savedOrientation = null;
        }
        if (Build.VERSION.SDK_INT >= 30 && window != null) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller == null) return;
            int bars = WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars();
            if (fullscreen) {
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                controller.hide(bars);
            } else {
                controller.show(bars);
            }
        } else if (decor != null) {
            int flags = View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION;
            int current = decor.getSystemUiVisibility();
            if (fullscreen) {
                decor.setSystemUiVisibility(current | flags | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
            } else {
                decor.setSystemUiVisibility(savedVisibility != null ? savedVisibility : current & ~flags);
            }
        }
        if (!fullscreen) savedVisibility = null;
    }
}
