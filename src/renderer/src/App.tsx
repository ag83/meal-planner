import React from 'react'
import { createHashRouter, RouterProvider } from 'react-router-dom'

import Detail from './routes/detail'
import FirstRun from './routes/first-run'
import Layout from './routes/layout'
import Root from './routes/root'
import Search from './routes/search'
import SettingsScreen from './routes/settings'

const AddScreen = React.lazy(() => import('./routes/add'))

const router = createHashRouter([
  { path: '/', element: <Root /> },
  { path: '/first-run', element: <FirstRun /> },
  {
    element: <Layout />,
    children: [
      { path: '/search', element: <Search /> },
      { path: '/add', element: <AddScreen /> },
      { path: '/settings', element: <SettingsScreen /> },
      { path: '/recipe/:id', element: <Detail /> }
    ]
  }
])

const App = (): React.JSX.Element => {
  return <RouterProvider router={router} />
}

export default App
