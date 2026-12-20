# Keep OwnNews JS bridge methods accessible to WebView
-keepclassmembers class com.arakawalab.ownnews.bridge.OwnNewsJsBridge {
    @android.webkit.JavascriptInterface <methods>;
}
