# Fullscreen / Expanded Mode Implementation

## Status: ✅ COMPLETE

The fullscreen (expanded mode) feature has been successfully implemented following the Devvit multi-entrypoint pattern.

## What Was Implemented

### 1. Devvit Entrypoints (devvit.json)
- **default**: Inline entry (splash.html with inline: true) - shown as a clipped preview
- **desktop**: Fullscreen webview for desktop Reddit
- **mobile**: Fullscreen webview for Reddit mobile app

### 2. Client-Side Expanded Mode (src/client/splash.ts)

#### Key Features:
- **Mobile Detection**: Uses context.client to detect mobile vs desktop
- **Mode Tracking**: Tracks inline vs expanded webview mode via getWebViewMode()
- **Landing Page Skip**: Fresh expanded webviews skip the landing page and go straight to dashboard
- **Reload-on-Return Guard**: Mobile workaround to prevent blank screens after backgrounding
- **Expand Handler**: Requests fullscreen presentation via requestExpandedMode()

#### Implementation Details:
- Mobile detection: const isMobile = context.client != null
- Expanded mode state tracking with webViewMode and pendingExpand flags
- skipLanding logic for fresh expanded webviews
- installReloadOnReturn() for mobile blank-screen prevention
- expandView() function using requestExpandedMode()

### 3. Build Configuration

#### Client Build (npm run build:client)
- Bundles src/client/splash.ts → public/splash.js
- Targets ES2023, ESM format
- Source maps enabled

#### Server Build (npm run build:server)
- Injects credentials via esbuild define
- Reads .env file for local development
- Watches for changes in dev mode

## How It Works

### User Flow:
1. User opens app → sees inline clipped preview (landing page)
2. User clicks "Open Dashboard" → requests expanded mode
3. Native container loads fresh webview with mobile or desktop entrypoint
4. Fresh webview detects it's already expanded → skips landing, shows dashboard directly
5. User can navigate within the fullscreen app
6. On mobile: if app backgrounds > 8s, reloads on return to prevent blank screen

### Technical Flow:
Inline (splash.html)
    ↓ [User clicks expand]
requestExpandedMode('mobile' | 'desktop')
    ↓
Native container creates new fullscreen webview
    ↓
Loads splash.html again with entrypoint=mobile|desktop
    ↓
getWebViewMode() returns 'expanded'
    ↓
skipLanding = true → bypass landing, show dashboard

## Credentials Status

All credentials are properly configured:
- ✅ ANIMESCHEDULE_API_TOKEN - loaded (30 chars)
- ✅ SIMKL_CLIENT_ID - loaded (64 chars)
- ⚠️ SIMKL_API_TOKEN - not set (optional, some endpoints may not work)

Credentials are accessed via:
- Devvit Runtime: settings.get() with Global Secrets
- Local Playtesting: process.env injected by esbuild

## Close Button Behavior (X Button)

### Fixed: Return to Landing Page

When the user clicks the X button in fullscreen mode to exit, the app now returns to the **landing page** in the inline view.

**Implementation:**
```typescript
addWebViewModeListener((mode: 'inline' | 'expanded') => {
  const wasExpanded = webViewMode === 'expanded'
  webViewMode = mode
  if (mode !== 'expanded') {
    pendingExpand = false
    // Returning from fullscreen (X button) → reset to landing page
    if (wasExpanded) {
      try { localStorage.removeItem(OPENED_KEY) } catch { }
      document.getElementById('landing-page')?.style.setProperty('display', '')
      document.getElementById('app-layout-wrapper')?.style.setProperty('display', 'none')
    }
  }
})
```

**How it works:**
1. User expands to fullscreen → sees dashboard
2. User clicks X button → fullscreen webview closes
3. Mode listener detects transition from 'expanded' to 'inline'
4. Clears `OPENED_KEY` flag from localStorage
5. Shows landing page, hides dashboard
6. Next time inline webview loads, it shows the starting landing page

**Result:** Clean return to the landing page when exiting fullscreen.

## Build Verification

- ✅ Client build: public/splash.js created successfully
- ✅ Server build: dist/server/ bundle created successfully
- ✅ No TypeScript errors
- ✅ No build warnings
- ✅ Close button returns to landing page (not dashboard)

## Files Modified

- devvit.json - Added entrypoints configuration
- src/client/splash.ts - Added expanded mode handling, mobile guards, landing skip, close button behavior
- dev/build-server.mjs - Already had credential injection (no changes needed)
- .env - Contains API credentials (no changes needed)
