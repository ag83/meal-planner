import React, { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'

import { vault } from '../lib/ipc'

const Root = (): React.JSX.Element => {
  const navigate = useNavigate()

  useEffect(() => {
    vault.getCurrent().then((info) => {
      navigate(info ? '/search' : '/first-run', { replace: true })
    })
  }, [navigate])

  return (
    <div className="flex min-h-screen items-center justify-center bg-bg">
      <span className="text-small text-hint">Loading…</span>
    </div>
  )
}

export default Root
