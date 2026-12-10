import React, { useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { Alert } from '../components/ui/alert'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { vault } from '../lib/ipc'

const FirstRun = (): React.JSX.Element => {
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const handleChoose = async (): Promise<void> => {
    setError(null)
    setLoading(true)
    try {
      const info = await vault.pick()
      if (info) {
        navigate('/search', { replace: true })
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to open vault folder.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-bg">
      <Card elevation="raised" className="w-full max-w-md p-8 text-center">
        <h1 className="text-h1 text-ink">Meal Planner</h1>
        <p className="mt-2 text-body text-muted">
          Choose a folder to store your recipe collection.
        </p>

        <Button size="lg" onClick={handleChoose} disabled={loading} className="mt-8 w-full">
          {loading ? 'Opening…' : 'Choose folder'}
        </Button>

        {error && (
          <Alert role="alert" className="mt-4">
            {error}
          </Alert>
        )}

        <p className="mt-6 text-small font-normal text-hint">
          Pick an empty folder to start a new collection, or pick an existing Meal Planner folder to
          pick up where you left off.
        </p>
      </Card>
    </div>
  )
}

export default FirstRun
