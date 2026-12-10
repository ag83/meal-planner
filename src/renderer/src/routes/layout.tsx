import React, { Suspense } from 'react'
import { Link, Outlet, useLocation } from 'react-router-dom'

const TABS = [
  { to: '/search', label: 'Search' },
  { to: '/add', label: 'Add' },
  { to: '/settings', label: 'Settings' }
]

const Layout = (): React.JSX.Element => {
  const { pathname } = useLocation()
  // A recipe is reached through search, so it stays under that tab; NavLink cannot express this.
  const currentTab = pathname.startsWith('/recipe/') ? '/search' : pathname

  return (
    <div className="flex h-screen flex-col bg-bg">
      <header className="flex h-12 flex-shrink-0 items-center bg-surface px-5 shadow-divider">
        <nav className="flex h-full gap-1">
          {TABS.map(({ to, label }) => (
            <Link
              key={to}
              to={to}
              aria-current={currentTab === to ? 'page' : undefined}
              className="flex h-full items-center px-3 text-small font-semibold text-muted transition-colors hover:text-ink aria-[current=page]:text-action aria-[current=page]:shadow-[inset_0_-3px_0_var(--color-action)]"
            >
              {label}
            </Link>
          ))}
        </nav>
      </header>
      <main className="min-h-0 flex-1">
        <Suspense fallback={null}>
          <Outlet />
        </Suspense>
      </main>
    </div>
  )
}

export default Layout
