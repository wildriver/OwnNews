import SwiftUI

struct ContentView: View {
    @StateObject private var model = NativeBridgeModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        GeometryReader { geo in
            let external = model.externalArticle
            let isDocked = model.posture.dualCapable
                && external != nil
                && (external?.side == .left || external?.side == .right)
            let halfW = floor(geo.size.width / 2)
            let primaryWidth = isDocked ? (geo.size.width - halfW) : geo.size.width
            let primaryX: CGFloat = (isDocked && external?.side == .left) ? halfW : 0
            let secondaryX: CGFloat = (external?.side == .left) ? 0 : primaryWidth

            let sheetBinding = Binding<ExternalArticleState?>(
                get: {
                    guard !isDocked else { return nil }
                    return model.externalArticle
                },
                set: { newValue in
                    if newValue == nil {
                        model.closeExternalArticle()
                    }
                }
            )

            // PrimaryWebView は常に同じ ZStack 階層に配置し、
            // 1画面 ↔ 2画面の切替でも再生成・リロードさせない
            ZStack(alignment: .topLeading) {
                PrimaryWebView(model: model)
                    .frame(width: primaryWidth, height: geo.size.height)
                    .offset(x: primaryX)

                if isDocked, let article = external {
                    ExternalArticleWebView(initialURL: article.url) {
                        withAnimation(.easeInOut(duration: 0.2)) {
                            model.closeExternalArticle()
                        }
                    }
                    .frame(width: halfW, height: geo.size.height)
                    .offset(x: secondaryX)
                    .overlay(alignment: article.side == .left ? .trailing : .leading) {
                        Rectangle()
                            .fill(Color(UIColor.separator))
                            .frame(width: 1)
                    }
                    .transition(.opacity)
                }
            }
            .onAppear {
                model.updatePosture(for: geo.size)
            }
            .onChange(of: geo.size) { newSize in
                model.updatePosture(for: newSize)
            }
            .onChange(of: scenePhase) { newPhase in
                model.handleScenePhase(newPhase)
            }
            .sheet(item: sheetBinding) { article in
                if model.posture.dualCapable {
                    ExternalArticleWebView(initialURL: article.url) {
                        model.closeExternalArticle()
                    }
                } else {
                    SafariView(url: article.url) {
                        model.closeExternalArticle()
                    }
                    .ignoresSafeArea()
                }
            }
        }
        .ignoresSafeArea(edges: .bottom)
    }
}
