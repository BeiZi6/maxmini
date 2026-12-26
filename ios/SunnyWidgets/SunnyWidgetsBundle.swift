import SwiftUI
import WidgetKit

/// Single shared WidgetBundle extension (2nd and final SideStore App ID: `app.maxmini.widgets`).
/// Exports Live Activity / Dynamic Island / StandBy + Control Center Controls + Lock/Home Widgets.
@main
struct SunnyWidgetsBundle: WidgetBundle {
    var body: some Widget {
        SunnyTaskLiveActivityWidget()
        SunnyWorkbenchWidget()
        SunnyVoiceControlWidget()
        SunnyRemoteDesktopControlWidget()
    }
}
