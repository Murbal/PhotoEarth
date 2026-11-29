// Entry of the iOS build (vite.ios.config.ts): the bridge goes in first, so `window.photoearth`
// exists before the renderer's modules run, then the same renderer as the desktop app.
import './install'
import '../renderer/src/main'
import './ios.css'
