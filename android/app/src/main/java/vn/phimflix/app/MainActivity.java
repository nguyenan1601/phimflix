package vn.phimflix.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Message;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.window.OnBackInvokedDispatcher;

/** Vỏ WebView mở thẳng bản web đang chạy: giao diện, phim và tài khoản luôn là bản mới nhất. */
public class MainActivity extends Activity {
    private static final String HOST = "app.phimflix.workers.dev";
    private static final String HOME = "https://" + HOST + "/";
    /** Rời app lâu hơn mức này thì tải lại khi quay về (web chỉ đồng bộ D1 và bỏ cache lúc load). */
    private static final long STALE_MS = 5 * 60 * 1000;

    private FrameLayout root;
    private WebView web;
    private View offline;
    private View fullscreen;
    private WebChromeClient.CustomViewCallback fullscreenCallback;
    private boolean loadFailed;
    private long stoppedAt;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.bg));
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            applyInsets(insets);
            return insets;
        });

        web = createWebView();
        root.addView(web);
        offline = createOfflineView();
        root.addView(offline);
        setContentView(root);

        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::goBack);
        }
        if (state == null || web.restoreState(state) == null) web.loadUrl(HOME);
    }

    @SuppressLint("SetJavaScriptEnabled")
    private WebView createWebView() {
        WebView view = new WebView(this);
        view.setBackgroundColor(getColor(R.color.bg));
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        // Cần bật để target="_blank" đi qua onCreateWindow thay vì đè lên trang chính.
        settings.setSupportMultipleWindows(true);
        if (isTv()) {
            // app.js dựa vào đuôi này để bật giao diện TV; wide viewport để nhận "width=1280".
            settings.setUserAgentString(settings.getUserAgentString() + " PhimFlixTV");
            settings.setUseWideViewPort(true);
            settings.setLoadWithOverviewMode(true);
        }
        view.setWebViewClient(new Client());
        view.setWebChromeClient(new Chrome());
        return view;
    }

    private View createOfflineView() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(getColor(R.color.bg));
        TextView text = new TextView(this);
        text.setText(R.string.offline);
        text.setTextSize(16);
        text.setGravity(Gravity.CENTER);
        text.setPadding(0, 0, 0, 48);
        Button retry = new Button(this);
        retry.setText(R.string.retry);
        retry.setOnClickListener(v -> reload());
        LinearLayout.LayoutParams wrap = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        box.addView(text, wrap);
        box.addView(retry, wrap);
        box.setVisibility(View.GONE);
        return box;
    }

    private void reload() {
        loadFailed = false;
        if (web.getUrl() == null) web.loadUrl(HOME);
        else web.reload();
    }

    /** Đang xem phim hoặc ở phòng xem chung: tải lại sẽ làm mất chỗ đang xem. */
    private boolean isWatching() {
        String url = web.getUrl();
        String hash = url == null ? null : Uri.parse(url).getEncodedFragment();
        return hash != null && (hash.startsWith("film/") || hash.startsWith("room/"));
    }

    @Override
    protected void onStart() {
        super.onStart();
        web.onResume();
        boolean stale = stoppedAt > 0 && SystemClock.elapsedRealtime() - stoppedAt > STALE_MS;
        if (loadFailed || (stale && !isWatching())) reload();
    }

    @Override
    protected void onStop() {
        super.onStop();
        stoppedAt = SystemClock.elapsedRealtime();
        web.onPause();
        // Ghi cookie phiên xuống đĩa ngay, tránh mất đăng nhập khi hệ thống kill app.
        CookieManager.getInstance().flush();
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onDestroy() {
        root.removeView(web);
        web.destroy();
        super.onDestroy();
    }

    /** Android 12 trở xuống; từ 13 dùng OnBackInvokedDispatcher. */
    @Override
    @SuppressWarnings("deprecation")
    @SuppressLint("GestureBackNavigation")
    public void onBackPressed() {
        goBack();
    }

    private boolean isTv() {
        return getPackageManager().hasSystemFeature(PackageManager.FEATURE_LEANBACK);
    }

    private void goBack() {
        if (fullscreen != null) {
            exitFullscreen();
        } else if (isTv() && offline.getVisibility() != View.VISIBLE) {
            // Đang điều khiển player nhúng hoặc mở hộp thoại: Back thoát chỗ đó trước.
            web.evaluateJavascript("window.tvBack ? window.tvBack() : false", handled -> {
                if (!"true".equals(handled)) leavePage();
            });
        } else {
            leavePage();
        }
    }

    private void leavePage() {
        if (web.canGoBack()) web.goBack();
        else moveTaskToBack(true);
    }

    @SuppressWarnings("deprecation")
    private void applyInsets(WindowInsets insets) {
        if (fullscreen != null) {
            root.setPadding(0, 0, 0, 0);
        } else if (Build.VERSION.SDK_INT >= 30) {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            root.setPadding(bars.left, bars.top, bars.right, bars.bottom);
        } else {
            root.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
        }
    }

    @SuppressWarnings("deprecation")
    private void setBarsHidden(boolean hidden) {
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            WindowInsetsController bars = getWindow().getInsetsController();
            if (bars == null) return;
            bars.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            if (hidden) bars.hide(WindowInsets.Type.systemBars());
            else bars.show(WindowInsets.Type.systemBars());
        } else {
            getWindow().getDecorView().setSystemUiVisibility(hidden
                    ? View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    : 0);
        }
        root.requestApplyInsets();
    }

    private void exitFullscreen() {
        if (fullscreen == null) return;
        root.removeView(fullscreen);
        fullscreen = null;
        WebChromeClient.CustomViewCallback callback = fullscreenCallback;
        fullscreenCallback = null;
        web.setVisibility(View.VISIBLE);
        web.requestFocus();
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        setBarsHidden(false);
        callback.onCustomViewHidden();
    }

    private class Chrome extends WebChromeClient {
        @Override
        public void onShowCustomView(View view, CustomViewCallback callback) {
            if (fullscreen != null) {
                callback.onCustomViewHidden();
                return;
            }
            fullscreen = view;
            fullscreenCallback = callback;
            web.setVisibility(View.INVISIBLE);
            root.addView(view, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
            setBarsHidden(true);
            view.requestFocus();
        }

        @Override
        public void onHideCustomView() {
            exitFullscreen();
        }

        /** Chỉ mở trình duyệt khi người dùng chạm vào link thật; popup quảng cáo do script mở bị chặn. */
        @Override
        public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message result) {
            WebView.HitTestResult hit = view.getHitTestResult();
            String url = hit.getExtra();
            if (isUserGesture && hit.getType() == WebView.HitTestResult.SRC_ANCHOR_TYPE
                    && url != null && url.startsWith("https://")) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))
                            .addCategory(Intent.CATEGORY_BROWSABLE));
                } catch (ActivityNotFoundException ignored) {
                    // Máy không có trình duyệt.
                }
            }
            return false;
        }
    }

    private class Client extends WebViewClient {
        /** Trang chính không bao giờ rời PhimFlix (player nhúng hay chuyển hướng sang quảng cáo). */
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            boolean https = "https".equals(url.getScheme());
            if (request.isForMainFrame()) return !(https && HOST.equals(url.getHost()));
            return !(https || "about".equals(url.getScheme()) || "blob".equals(url.getScheme()));
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame()) return;
            loadFailed = true;
            offline.setVisibility(View.VISIBLE);
            offline.requestFocus();
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (loadFailed) return;
            offline.setVisibility(View.GONE);
            web.requestFocus();
        }

        /** Hệ thống thu hồi tiến trình render (thiếu RAM): dựng lại thay vì crash cả app. */
        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            recreate();
            return true;
        }
    }
}
