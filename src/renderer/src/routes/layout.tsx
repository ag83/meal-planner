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
    <div className="flex h-screen flex-col bg-stone-50">
      <header className="flex h-12 flex-shrink-0 items-center border-b border-stone-200 bg-white px-5">
        <nav className="flex gap-1">
          {TABS.map(({ to, label }) => (
            <Link
              key={to}
              to={to}
              aria-current={currentTab === to ? 'page' : undefined}
              className="rounded-lg px-3 py-1.5 text-sm font-medium text-stone-500 transition-colors hover:bg-stone-100 aria-[current=page]:bg-stone-800 aria-[current=page]:text-white"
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
