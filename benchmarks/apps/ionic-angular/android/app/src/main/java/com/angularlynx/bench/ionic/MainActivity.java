package com.angularlynx.bench.ionic;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // A plugin in the app's own code is registered here, before the bridge starts, as
        // Capacitor's docs on custom native code show.
        registerPlugin(AppStartupPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
