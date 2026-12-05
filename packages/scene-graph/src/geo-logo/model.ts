import { readPluginData, withPluginData } from '../plugin-data/field'
import { OPEN_PENCIL_PLUGIN_DATA } from '../plugin-data/fields'
import type { SceneNode } from '../types'
import type { GeoConstruction } from './schema'

/** The construction a logo frame keeps, or undefined when it has none or it is not valid. */
export function readGeoConstruction(
  node: Pick<SceneNode, 'pluginData'>
): GeoConstruction | undefined {
  return readPluginData(node.pluginData, OPEN_PENCIL_PLUGIN_DATA.geoConstruction)
}

/** `node`'s plugin data with its construction set, or removed when `construction` is undefined. */
export function withGeoConstruction(
  node: Pick<SceneNode, 'pluginData'>,
  construction: GeoConstruction | undefined
): SceneNode['pluginData'] {
  return withPluginData(node.pluginData, OPEN_PENCIL_PLUGIN_DATA.geoConstruction, construction)
}
