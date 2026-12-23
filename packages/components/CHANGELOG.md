# Changelog

Changes to `@r4pm/components` by release.

## 0.6.0 (2026-12-23)

- Typed `controls` for every view with settings, e.g., `DfgControls` with `DEFAULT_DFG_CONTROLS` (**Breaking**)
  - A field given in `controls` is fixed; `defaultControls` only sets start values; all other fields stay in the view state
  - View-state keys are the field names now. Renamed keys: `layoutDirection` -> `direction` and `showTextLabels` -> `textLabels` (OC-DECLARE), `workload.group` -> `group`, `ocpnAnimation.tab` -> `tab`, `violations.show` -> `show`, `variantIdx` -> `variant`, `prefixTree.color` -> `colorBy`
  - OC-DECLARE: `controls` replaces `direction`, `showTextLabels`, `hiddenArcTypes`, `hiddenObjectTypes`, `hiddenActivities` and their `on...Change` props; directions are `"LR"`/`"TB"` instead of `"RIGHT"`/`"DOWN"`
  - Removed `initialSelectedVariantIndices` (`LogVariants`), `initialMode` (workbenches) and `allowForcedFiring` (`PetriNetWorkbench`); use `defaultControls` or `controls` instead
- `load(controls, signal)` as an alternative to `data` for views with engine parameters (e.g., `ExecutionGraphView`, `DottedChart`)
  - All fields of their `*Controls` are now required; start from `DEFAULT_*_CONTROLS` (**Breaking**)
- Looser inputs: DFGs without counts or start/end activities, OCPNs without markings, OC-DECLARE arcs without counts, `RustPetriNet` in the Petri net views, `string[]` in the choosers
  - Some data fields are now optional, e.g., `FreqItem.count` and `LogAlignments.aggregated` (**Breaking** for code reading them)
  - Removed the unused `TraceVariants.act_to_index` (**Breaking**)
- New helpers to build view data on the client: `compareDfgs`, `aggregateAlignments`, `caseDurationsFrom`, `fromOcTypeGraph`
- DFG edge slider keeps every shown activity connected to start and end (`arcFilter`, default `"connected"`; `"top"` for the old behavior) (**Breaking**)
- `settings={false}`, `legend={false}` and `panel={false}` hide the settings card, legend or side panel
- `onSelect` and context menu `actions` for more views (Petri nets, OCPNs, process trees, OCEL type graph, variants, ...)
- `exportKey` on more views, so that several of them can share one `ViewerExportFrame`
- Alignment net: transition bars only count the transition's executions; extra events (log moves) get their own indicator, all counts show on hover
- DFG comparison: compact summary in the legend card
- `ExecutionGraphView` lays out the graph itself; removed `ExecutionGraph.layout` (**Breaking**)
- `ProcessMapAnimationData.source` takes the DFG or OC-DFG directly (**Breaking**)
- Renamed `actions` -> `toolbarEnd` (`EventLogEditor`, `OcelEditor`) and `objectID` -> `objectId` (`ObjectAttributeChangesChart`) (**Breaking**)
- `ReflowView`: `searchFlow` takes `[activity, objectType]` pairs (**Breaking**)
- `colorOf` returning `undefined` falls back to the default palette in all views
- Fix `alignmentStyle` in `AlignmentListViewer` and `colorOf` in `PerformanceSpectrumView`
- Importing `@r4pm/components` no longer loads Plotly

### Migration Guide
- OC-DECLARE:
  - Old: `<OCDeclareViz direction="DOWN" />`
  - New: `<OCDeclareViz defaultControls={{ direction: "TB" }} />`
  - Old: `<OCDeclareViz direction={dir} onDirectionChange={setDir} />`
  - New: `<OCDeclareViz controls={{ direction: dir }} onControlsChange={(c) => setDir(c.direction)} />`
- Start values of other views: e.g., `initialMode="edit"` -> `defaultControls={{ mode: "edit" }}`
- Saved view states: rename the keys listed above
- Props of views with engine parameters are type aliases: `interface X extends ExecutionGraphViewProps` -> `type X = ExecutionGraphViewProps & { ... }`

## 0.5.2 (2026-12-14)

- `VariantTimeProfileChart`: per-step histograms of the time since case start and since the predecessor, with the expected distribution
  - Optional `distributions` in the profile data; without them, the percentile bands are shown as before
  - `inMemoryVariantTiming` computes them from the cases
- Extraction blueprint: assistant panel that asks a language model for a blueprint and validates each answer
  - `AssistOptions.fetch` replaces `fetch` for the provider requests
  - `onReport` sends the counts of a blueprint run to the model
- Extraction blueprint: `onConnectionForDrop(pathOrName)` -> `onConnectionsForDrop(dataTransfer)`, which returns one connection per dropped file (**Breaking**)

## 0.5.1 (2026-11-27)

- `flowProps` on every React Flow view to override its React Flow settings; deprecates `editorProps` of the Petri net editor
- `PathSchemaSelectors`: the source, target and length pickers on their own; `PathSchemasView` takes `selectors={false}`
- `ReflowView` takes `searchFlow`, to move cells in and out of the flow layer
- `DfgDiffViewer` compares arcs by occurrences per case; `DfgComparison` takes an optional `split_ms`
- `PerformanceSpectrumView` draws many lines faster
- `AlignmentNetViewer` stacks its side panel below the net on narrow screens
- `ExecutionGraphView`: `excluded` -> `longLived`, plus `controls.included`; `ExecutionGraph` adds `total_events` (**Breaking**)
- `OcelTypeGraphViewer`: `autoScopeLimit` -> `autoObjectTypes` (**Breaking**)
- `EventSignatures` adds `events_with_several` and `per_object_type` (**Breaking**)
- Fix tooltips flipping sides in a loop near a window edge
- DFG can zoom out further (`minZoom` 0.05)

## 0.5.0 (2026-11-19)

- New views for event logs: `LogOverviewBoard`, `PerformanceSpectrumView`, `PrefixTreeView`, `ModelSweepChart`, `DfgDiffViewer`
- New views for OCEL: `OcelOverviewBoard`, `ObjectPopulationView`, `LifecycleMapView`, `ObjectLifelinesView`, `EventSignaturesView`, `PathSchemasView`, `ExecutionGraphView`, `ReflowView`, `ViolationExplorer`
- New views for both: `OcelHealthView` (data-quality checks, with repairs via `onRepair`), `WorkloadCalendar`
- Animations (need `viz`): `ProcessMapAnimation`, `PetriNetAnimation`, `OcpnAnimation`
- View kit for host views: `Toolbar`, `OptionMenu`, `Segmented`, `Metric`/`MetricRow`, `Section`, `Bar`, `LegendItem`, `RampLegend`, `TypeChip`, `TypeBadges`, formatters
  - Tables: `SearchField`, `SortableHeader`, `ExpandableRow`, `TablePager`
  - `VariantSelect`, `TimeZonePicker`, `CardPickerButton` (`/ui`)
  - Progress of long engine calls: `JobProgressCard`, `JobProgressStrip`, `PartialResultStrip`
- `badges` on `OCDFGViewer` and the OCPN viewer and workbench; `topLeftExtra` on `OCDFGViewer`
- `OCDeclareViz` takes `onExploreViolations`
- `AlignmentNetViewer` shows `precision` on a tab and exports its moves bars
- Move colors are the same everywhere: green (sync), orange (model), amber (log)
- `StatCards` render as `Metric` tiles
- Node borders of DFG and OC-DECLARE accept any CSS color from `colorOf`
- Removed `title` (`DottedChart`) and `triggerVariant` (`TypeScopeSelector`) (**Breaking**)
- `RustPetriNet`: a transition's `label` is always present, `null` for a silent transition (**Breaking**)
- `SearchError` adds `"Cancelled"` (**Breaking**)
- Extraction blueprint types follow rust4pm 0.7 (**Breaking**)

## 0.4.1 (2026-10-28)

- `VariantTimeProfileChart` (`/charts`): the time since case start at each step of a variant; `inMemoryVariantTiming` builds its loaders
- `DottedChart` can order its cases
- `SearchSelect` and `usePagedList` (`/ui`)
- The choosers mark the selected entry and open at it
- Fix `ViewStateProvider` dropping the first of two writes in one event handler

## 0.4.0 (2026-10-26)

- Graph layout through rust4pm's visualization: `ViewerConfig.viz` (`VizTransport`) replaces `ViewerConfig.layout` (**Breaking**)
  - `/viz/wasm` (`wasmViz`) replaces `/elk-layout` and `/rust-layout/wasm`; `elkjs` is no longer a dependency
  - Removed `layoutOverride`, `renderSvg`, the `StyledGraph` types and the `createRust*Layout` functions
  - `/petri` layout helpers -> `layoutPetriElements`, `petriElementsSvg`, `layoutOcpnElements`, `ocpnElementsSvg`; `/process-tree` drops its layout helpers
- Renamed `DirectlyFollowsGraph` -> `Dfg`, `OCDirectlyFollowsGraph` -> `OcDfg`; `OcDfg` has no `object_counts`, use the `objectCounts` prop (**Breaking**)
- OCPN views take rust4pm's `Ocpn` instead of `ObjectCentricPetriNet` (**Breaking**)
- Renamed `PTNode` -> `ProcessTreeNode`; new operators `Interleaving` and `InclusiveChoice` (**Breaking**)
- Alignment types follow rust4pm, e.g., `PlaceID` is a number (**Breaking**)
- `ViewerConfig.routing` (`"diagonal"` or `"orthogonal"`)
- `layoutModel`, `modelSvg`, `layoutGraph` and `layoutTree` lay out and draw models and custom graphs
- OC-DECLARE: `DiscoveryForm`, `.ocdeclare` model files, Hide and Focus on an activity
- `RustPetriNet`, `toRustPetriNet` and `normalizePetriNet`
- `NumberField` (`/ui`)

## 0.3.2 (2026-08-24)

- `llms.txt`, a reference for coding agents, ships with the package
- `ViewerExportFrame` takes `onError` and `menuPlacement` and offers the viewer's SVG
- `OCDeclareViz` takes `relayoutOnChange`; `ThemeColor` is exported

## 0.3.1 (2026-08-20)

- Fix missing `/process-tree` and `/extraction-blueprint` entries in the published package

## 0.3.0 (2026-08-19)

- `@r4pm/components/extraction-blueprint`: `BlueprintGraph` and editors for extraction blueprints
- `@r4pm/components/rules.css` for apps with their own Tailwind build
- `CardSelector` (`/ui`)

## 0.2.1 (2026-07-27)

- `ProcessTreeViewer`, `ProcessTreeWorkbench` and the process-tree editor (`/process-tree`)
- `OcelTypeGraph`, `OcelTypeGraphViewer`, `TypeScopeSelector`, `OcelSchemaPath`, `AttributeValueStats`
- `ViewStateProvider` and `useViewSetting` let the host hold display settings
- `OCDeclareViz` edits OC-DECLARE models
- `OCELCountInfo` shows attributes; `JSONViewer` renders a collapsible tree

## 0.2.0 (2026-07-10)

- Graph viewers need a layout engine in `ViewerConfig.layout`, e.g., from `/elk-layout` or `/rust-layout/wasm` (**Breaking**)
- `@tanstack/react-query` is no longer a peer dependency (**Breaking**)
- `VectorExportSource.toSvg` may return a promise (**Breaking**)
- DFG settings switch between top-down and left-to-right

## 0.1.2 (2026-07-06)

- `DirectlyFollowsGraph`: `start_activities` and `end_activities` are records of counts; `OCDirectlyFollowsGraph` adds `object_counts`, replacing the `objectCounts` prop (**Breaking**)
- Fix SVG export colors drawn black in some programs

## 0.1.1 (2026-07-02)

- `colorOf` is optional on `ActivitySequence`, `DeviationAlignmentStrip`, `TraceAlignmentStrip` and `ObjectCentricSequence`
- Storybook pages list the prop types of each component

## 0.1.0 (2026-07-01)

- First release: viewers for Petri nets, OCPNs, DFGs, OC-DFGs, OC-DECLARE, alignments, variants and OCEL summaries; charts; simulators and workbenches; event log and OCEL editors
