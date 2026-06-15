package com.ronit.openclawtunnel;

import android.app.Activity;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.ViewGroup;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;

public class DashboardActivity extends Activity {
    static final String EXTRA_PATH = "com.ronit.openclawtunnel.PATH";
    private static final int LOAD_RETRY_DELAY_MS = 500;
    private static final int LOAD_RETRY_MAX = 30;

    private WebView webView;
    private Handler handler;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private boolean destroyed = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        handler = new Handler(Looper.getMainLooper());
        ProxyConfig config = ProxyConfig.load(this);
        Intent service = TunnelService.startIntent(this);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(service);
        } else {
            startService(service);
        }

        webView = new WebView(this);
        webView.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        webView.setWebViewClient(new WebViewClient());
        webView.setWebChromeClient(new WebChromeClient());
        setContentView(webView);
        String path = getIntent().getStringExtra(EXTRA_PATH);
        if (path == null || path.length() == 0 || path.charAt(0) != '/') path = "/";
        final int localPort = config.localPort;
        final String url = "http://127.0.0.1:" + localPort + path;
        loadWhenReady(url, localPort, 0);
    }

    private void loadWhenReady(final String url, final int localPort, final int attempt) {
        handler.postDelayed(new Runnable() {
            @Override
            public void run() {
                if (destroyed) return;
                runInBackground(new Runnable() {
                    @Override
                    public void run() {
                        final boolean ready = canConnect("127.0.0.1", localPort, 350);
                        handler.post(new Runnable() {
                            @Override
                            public void run() {
                                if (destroyed || webView == null) return;
                                if (ready || attempt + 1 >= LOAD_RETRY_MAX) {
                                    webView.loadUrl(url);
                                    return;
                                }
                                loadWhenReady(url, localPort, attempt + 1);
                            }
                        });
                    }
                });
            }
        }, attempt == 0 ? 300 : LOAD_RETRY_DELAY_MS);
    }

    private void runInBackground(Runnable task) {
        if (destroyed) return;
        try {
            worker.execute(task);
        } catch (RejectedExecutionException ignored) {
        }
    }

    private boolean canConnect(String host, int port, int timeoutMs) {
        Socket socket = new Socket();
        try {
            socket.connect(new InetSocketAddress(host, port), timeoutMs);
            return true;
        } catch (IOException ignored) {
            return false;
        } finally {
            try {
                socket.close();
            } catch (IOException ignored) {
            }
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        if (handler != null) {
            handler.removeCallbacksAndMessages(null);
        }
        worker.shutdownNow();
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
