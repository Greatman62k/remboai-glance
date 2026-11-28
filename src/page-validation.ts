import { validateEvenHubPageContainer } from '@evenrealities/even_hub_sdk'
import { glassesPageToPayload, type GlassesPage } from './glasses-ui.ts'

/** A page the app itself built that violates native limits. Retrying the same page cannot help. */
export class PermanentDisplayError extends Error {
  readonly name = 'PermanentDisplayError'
  readonly permanent = true
}

/** Throws if the page would be rejected by the G2 native container model. */
export function validateGlassesPage(page: GlassesPage): void {
  const payload = glassesPageToPayload(page)
  const text = payload.textObject ?? []
  const lists = payload.listObject ?? []
  const images = 0
  const total = text.length + lists.length + images
  const captureTargets = [
    ...text.map((container) => container.isEventCapture === 1),
    ...lists.map((container) => container.isEventCapture === 1),
  ].filter(Boolean).length
  const names = [
    ...text.map((container) => container.containerName ?? ''),
    ...lists.map((container) => container.containerName ?? ''),
  ]
  const ids = [
    ...text.map((container) => container.containerID),
    ...lists.map((container) => container.containerID),
  ]
  const validLists = lists.every((container) => {
    const itemContainer = container.itemContainer
    const itemNames = itemContainer?.itemName ?? []
    return itemContainer?.itemCount === itemNames.length && itemNames.length > 0 &&
      itemNames.length <= 20 && itemNames.every((name) => name.length <= 64) &&
      (itemContainer.itemWidth ?? 0) <= (container.width ?? 0)
  })
  const withinCanvas = [...text, ...lists].every((container) =>
    (container.xPosition ?? -1) >= 0 && (container.yPosition ?? -1) >= 0 &&
    (container.xPosition ?? 0) + (container.width ?? 0) <= 576 &&
    (container.yPosition ?? 0) + (container.height ?? 0) <= 288)
  if (payload.containerTotalNum !== total || total < 1 || total > 12 || text.length + lists.length > 8 ||
      images > 4 || !validLists || captureTargets !== 1 || !withinCanvas ||
      names.some((name) => !name || name.length > 16) || new Set(names).size !== names.length ||
      ids.some((id) => id === undefined) || new Set(ids).size !== ids.length) {
    throw new PermanentDisplayError('The G2 page does not meet native container constraints.')
  }
  const sdkValidation = validateEvenHubPageContainer(payload)
  if (!sdkValidation.valid) throw new PermanentDisplayError(sdkValidation.message)
}
