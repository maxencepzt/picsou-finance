import { PiggyBank } from 'lucide-react'
import { SidecarSessionPanel } from './SidecarSessionPanel'

/** Fortuneo: login, password and SMS code through the shared sidecar panel (upstream 2bcaf7df). */
export function FortuneoPanel({ onConnected }: { onConnected?: () => void } = {}) {
  return (
    <SidecarSessionPanel
      provider="fortuneo"
      translationPrefix="sync.fortuneo"
      fieldIdPrefix="fortuneo"
      loginIcon={PiggyBank}
      onConnected={onConnected}
    />
  )
}
