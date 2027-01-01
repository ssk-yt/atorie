import {
  analyzeClusters,
  analyzeColors,
  analyzeOverlaps,
  analyzeSpacing,
  analyzeTypography,
  diffApply,
  diffShow,
  lint,
  lintFix
} from '#core/tools/analyze'
import {
  captureCodeLayer,
  createCodeLayer,
  getCodeLayer,
  setCodeLayerParams,
  updateCodeLayer
} from '#core/tools/code-layers'
import { designToComponentMap, designToTokens, importDesignTokens } from '#core/tools/codegen'
import { addComment, getComments, replyToComment, resolveComment } from '#core/tools/comments'
import {
  createInstance,
  createPage,
  createConnectorTool,
  createShape,
  createSlice,
  createVector,
  exposeInstanceSwap,
  combineAsVariants,
  createSlot,
  fetchIconsTool,
  getBehaviour,
  importMermaid,
  importSVG,
  insertIcon,
  searchIconsTool,
  setBehaviour
} from '#core/tools/create'
import {
  geoApply,
  geoBand,
  geoLint,
  geoNew,
  geoPreview,
  geoQuery,
  geoSVG,
  geoTrace
} from '#core/tools/geo-logo'
import { editIslands, listIslands } from '#core/tools/islands'
import {
  setBlend,
  setConstraints,
  setEffects,
  setFont,
  setFontRange,
  setImageFill,
  setMinMax
} from '#core/tools/modify'
import {
  diffJSX,
  getComponents,
  getCurrentPage,
  getFontStatus,
  getPageTree,
  insertLibraryComponent,
  listAvailableFonts,
  listLibraries,
  listPages,
  getBounds,
  queryNodes,
  selectNodes,
  switchPage
} from '#core/tools/read'
import type { ToolDef } from '#core/tools/schema'
import { getStatuses, setStatus } from '#core/tools/statuses'
import {
  arrangeNodes,
  cloneNodes,
  flattenNodes,
  groupNodes,
  nodeAncestors,
  nodeBindings,
  nodeReplaceWith,
  nodeToComponent,
  ungroupNodes
} from '#core/tools/structure'
import {
  getThread,
  listThreads,
  placeThread,
  postToThread,
  setThreadIsland,
  setThreadSummary,
  startThread
} from '#core/tools/threads'
import {
  bindVariable,
  createCollection,
  createVariable,
  deleteCollection,
  deleteVariable,
  getCollection,
  getVariable,
  getVariableModes,
  listCollections,
  listVariables,
  setVariable,
  setVariableMode
} from '#core/tools/variables'
import {
  booleanOperation,
  exportImage,
  exportPDF,
  exportSVG,
  pathGet,
  pathSet,
  pathTransform,
  viewportGet,
  viewportSet
} from '#core/tools/vector'

/**
 * Extended tools not in CORE_TOOLS — variables, vector ops, analysis,
 * codegen, advanced structure, path manipulation, etc.
 */
export const EXTENDED_TOOLS: ToolDef[] = [
  // Read (advanced)
  getPageTree,
  getCurrentPage,
  listPages,
  selectNodes,
  queryNodes,
  getComponents,
  listLibraries,
  insertLibraryComponent,
  switchPage,
  getBounds,
  getComments,
  addComment,
  replyToComment,
  resolveComment,
  setThreadSummary,
  placeThread,
  setThreadIsland,
  startThread,
  postToThread,
  listThreads,
  getThread,
  createCodeLayer,
  updateCodeLayer,
  getCodeLayer,
  setCodeLayerParams,
  captureCodeLayer,
  listIslands,
  editIslands,
  getStatuses,
  setStatus,
  getFontStatus,
  listAvailableFonts,
  // Create (advanced)
  createShape,
  searchIconsTool,
  insertIcon,
  fetchIconsTool,
  combineAsVariants,
  createInstance,
  exposeInstanceSwap,
  createSlot,
  getBehaviour,
  setBehaviour,
  createPage,
  createVector,
  createSlice,
  createConnectorTool,
  importSVG,
  importMermaid,
  // Modify (advanced)
  setEffects,
  setFont,
  setConstraints,
  setMinMax,
  setFontRange,
  setBlend,
  setImageFill,
  // Structure (advanced)
  cloneNodes,
  groupNodes,
  ungroupNodes,
  flattenNodes,
  nodeToComponent,
  nodeAncestors,
  nodeBindings,
  nodeReplaceWith,
  arrangeNodes,
  // Variables
  listVariables,
  listCollections,
  getVariable,
  createVariable,
  setVariable,
  deleteVariable,
  bindVariable,
  setVariableMode,
  getVariableModes,
  getCollection,
  createCollection,
  deleteCollection,
  // Vector & export
  booleanOperation,
  pathGet,
  pathSet,
  pathTransform,
  viewportGet,
  viewportSet,
  exportSVG,
  exportPDF,
  exportImage,
  // Geometric logos (fork, docs/03 §1.6)
  geoNew,
  geoApply,
  geoQuery,
  geoLint,
  geoPreview,
  geoSVG,
  geoBand,
  geoTrace,
  // Analyze & diff
  analyzeColors,
  analyzeTypography,
  lint,
  lintFix,
  analyzeSpacing,
  analyzeClusters,
  analyzeOverlaps,
  diffShow,
  diffApply,
  diffJSX,
  // Codegen
  designToTokens,
  importDesignTokens,
  designToComponentMap
]
