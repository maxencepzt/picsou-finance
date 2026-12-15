import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { useEffect, useState, type ReactNode } from 'react'
import { registerImpersonationResetHandler } from '@/lib/api-client'
import { createQueryClient } from '@/lib/query-client'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Toaster } from '@/components/shared/Toaster'

export function Providers({
  children,
  queryClient: providedClient,
}: {
  children: ReactNode
  queryClient?: QueryClient
}) {
  const [defaultClient] = useState(() => providedClient ?? createQueryClient())
  const queryClient = providedClient ?? defaultClient

  useEffect(
    () => registerImpersonationResetHandler(() => {
      void queryClient.invalidateQueries()
    }),
    [queryClient],
  )

  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        {children}
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  )
}
