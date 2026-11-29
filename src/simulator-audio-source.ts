import { AudioInputSource } from '@evenrealities/even_hub_sdk'

/** Simulator 0.9.5 omits the source field; production keeps unknown sources rejected. */
export function resolveSimulatorAudioSource(
  source: AudioInputSource | null,
  fallbackEnabled: boolean,
): AudioInputSource | null {
  return source ?? (fallbackEnabled ? AudioInputSource.Glasses : null)
}
