/** @type {import('tailwindcss').Config} */
// Tokens of the interface redesign (docs/interfaz.md). Values come from the
// approved proposal, section 3.5. Keep hex values here: Tailwind derives the
// opacity variants (bg-acc/14, border-danger/30) from them and index.css
// exposes the same values as CSS variables through theme().
module.exports = {
  content: ['./src/renderer/index.html', './src/renderer/src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg0: '#0a0c0f', // app background and around the viewer
        bg1: '#111419', // panels
        bg2: '#181c22', // cards and headers
        bg3: '#222831', // control at rest
        bg4: '#2d343e', // control hover
        line: '#262c35', // dividers
        line2: '#39424e', // input and popover borders
        tx1: '#eef1f5', // primary text, 16.3:1 on bg1
        tx2: '#b9c1cc', // secondary text, 10.2:1
        tx3: '#8f99a7', // tertiary text, the lightest grey allowed (6.4:1 on bg1)
        acc: '#4cc2ff', // focus, selection, active tool
        pri: '#1f6fe5', // Export and the primary action of a dialog only
        'pri-hover': '#1b63ce', // retain white text contrast on hover
        ia: '#c6a6ff', // everything the agent placed
        'ia-bg': '#33215a',
        ok: '#3ecf8e', // accepted
        warn: '#f5b13d', // touched, unsaved
        danger: '#ff7a7a', // delete
        kind: {
          video: { DEFAULT: '#2b5cae', edge: '#6a9cf5' },
          image: { DEFAULT: '#23708c', edge: '#5cc4e6' },
          audio: { DEFAULT: '#1c6b4b', edge: '#4fcf95' },
          text: { DEFAULT: '#93500f', edge: '#f2a54a' },
          effect: { DEFAULT: '#6b3a9e', edge: '#bb8cf2' }
        }
      },
      fontFamily: {
        sans: ['"Segoe UI Variable Text"', '"Segoe UI Variable"', '"Segoe UI"', 'system-ui', 'sans-serif'],
        mono: ['"Cascadia Mono"', 'Consolas', 'ui-monospace', 'monospace']
      },
      fontSize: {
        title: ['15px', { lineHeight: '20px', fontWeight: '650' }], // panel title
        body: ['13px', { lineHeight: '18px' }], // buttons, fields, lists
        label: ['12px', { lineHeight: '16px' }], // field labels, help
        micro: ['11px', { lineHeight: '14px' }] // absolute minimum: track codes, ruler, IA badge (mono or bold only)
      },
      opacity: {
        12: '0.12',
        14: '0.14'
      },
      boxShadow: {
        pop: '0 10px 30px rgb(0 0 0 / 0.55), 0 0 0 1px rgb(0 0 0 / 0.2)'
      },
      zIndex: {
        popover: '200',
        dialog: '300',
        tooltip: '400'
      }
    }
  },
  plugins: []
}
