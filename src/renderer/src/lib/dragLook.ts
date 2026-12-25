/** Lower above ground than this (meters), the camera counts as standing there, eye-level mode or not. */
const STANDING_MAX_AGL = 10

export interface DragContext {
  eyeLevel: boolean
  viewfinder: boolean
  /** Height above the ground below, meters; null when unknown. */
  heightAboveGround: number | null
}

/**
 * Whether a drag turns the view in place instead of moving the camera. Near the ground every
 * drag does: panning needs ground below the camera to grab, and on a slope rising above it
 * Cesium strafes sideways instead. In the viewfinder the main drag (left button, one finger,
 * two-finger scroll) aims the lens at any height, while the orbit gestures keep orbiting.
 */
export function dragLooks(context: DragContext, main: boolean): boolean {
  const { eyeLevel, viewfinder, heightAboveGround } = context
  if (eyeLevel || (heightAboveGround !== null && heightAboveGround < STANDING_MAX_AGL)) return true
  return viewfinder && main
}
