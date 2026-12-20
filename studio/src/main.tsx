import React from 'react'
import { createRoot } from 'react-dom/client'
import { MantineProvider, Menu, createTheme } from '@mantine/core'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@mantine/core/styles.css'
import { App } from './App'
import { guardProject } from './projectGuard'

guardProject()

const theme = createTheme({
  primaryColor: 'yellow',
  fontFamily: 'Inter, system-ui, sans-serif',
  fontFamilyMonospace: 'JetBrains Mono, ui-monospace, monospace',
  defaultRadius: 'sm',
  components: {
    // Long menus scroll instead of running off the screen: at most 45% of the
    // window, and flipped to whichever side of the button has more room.
    Menu: Menu.extend({
      defaultProps: { middlewares: { flip: true, shift: true } },
      styles: { dropdown: { maxHeight: '45vh', overflowY: 'auto' } },
    }),
  },
})

const queries = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false } } })

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <MantineProvider theme={theme} defaultColorScheme="dark">
      <QueryClientProvider client={queries}>
        <App />
      </QueryClientProvider>
    </MantineProvider>
  </React.StrictMode>,
)
