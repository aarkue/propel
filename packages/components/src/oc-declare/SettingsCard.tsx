import { Button, Card, IconButton, Popover, Text } from "@r4pm/components/ui";
import { useMemo } from "react";
import { PiArrowDown, PiArrowRight, PiCaretDown, PiGearSix } from "react-icons/pi";
import { Legend } from "./Legend";
import { FrequencyPicker } from "../inputs/FrequencyPicker";
import type { ColorResolver } from "./VizContext";
import type { ArcType } from "./types";
import type { LayoutDirection } from "../viewer/viewer-config";
import type { OcDeclareFixedControls } from "./controls";

const ALL_ARC_TYPES: ArcType[] = ["AS", "EF", "EP", "DF", "DP"];

export interface SettingsCardProps {
  direction: LayoutDirection;
  onDirectionChange: (d: LayoutDirection) => void;
  textLabels: boolean;
  onTextLabelsChange: (v: boolean) => void;
  hiddenArcTypes: ReadonlySet<string>;
  onToggleArcType: (t: string) => void;
  objectTypes: string[];
  /** Optional objects per type. Like `activityCounts` for the object-type picker. */
  objectTypeCounts?: Record<string, number>;
  hiddenObjectTypes: ReadonlySet<string>;
  onSetHiddenObjectTypes: (next: Set<string>) => void;
  activities: string[];
  /** Default true. A host that offers the activity picker elsewhere leaves it out here. */
  showActivities?: boolean;
  /** Optional per-activity event counts. Present: the picker sorts by frequency, shows bars + counts
   *  and a top-N cutoff rail. Absent: it sorts by name and shows name + color only. */
  activityCounts?: Record<string, number>;
  hiddenActivities: ReadonlySet<string>;
  onSetHiddenActivities: (next: Set<string>) => void;
  /** Arc types on screen (post EF/EP collapse); limits the legend. Absent: show all as guidance. */
  usedArcTypes?: ReadonlySet<string>;
  showCombined: boolean;
  arcsCount?: number;
  activityColor: ColorResolver;
  objectTypeColor: ColorResolver;
  /** Settings shown disabled with their value, for fields the host fixes. */
  fixed?: OcDeclareFixedControls;
}

function SegButton({
  active,
  title,
  onClick,
  disabled,
  children,
}: {
  active: boolean;
  title: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={disabled}
      className={`px-1.5 py-1 text-[11px] leading-none disabled:opacity-60 disabled:cursor-default ${active ? "bg-(--gray-12) text-(--gray-1)" : "bg-(--color-panel-solid) text-(--gray-9) hover:bg-(--gray-a3)"}`}
      title={title}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** The shared settings/legend card of the OC-DECLARE surface (viewer and editor). */
export function SettingsCard({
  direction,
  onDirectionChange,
  textLabels,
  onTextLabelsChange,
  hiddenArcTypes,
  onToggleArcType,
  objectTypes,
  objectTypeCounts,
  hiddenObjectTypes,
  onSetHiddenObjectTypes,
  activities,
  showActivities = true,
  activityCounts,
  hiddenActivities,
  onSetHiddenActivities,
  usedArcTypes,
  showCombined,
  arcsCount,
  activityColor,
  objectTypeColor,
  fixed = {},
}: SettingsCardProps) {
  const hasActivityCounts = useMemo(
    () => !!activityCounts && activities.some((a) => (activityCounts[a] ?? 0) > 0),
    [activityCounts, activities],
  );
  const activityItems = useMemo(
    () => Object.fromEntries(activities.map((a) => [a, activityCounts?.[a] ?? 0])),
    [activities, activityCounts],
  );
  const selectedActivities = useMemo(
    () => new Set(activities.filter((a) => !hiddenActivities.has(a))),
    [activities, hiddenActivities],
  );
  const shownActivityCount = selectedActivities.size;
  const hasObjectTypeCounts = !!objectTypeCounts && objectTypes.some((t) => (objectTypeCounts[t] ?? 0) > 0);
  const selectedObjectTypes = useMemo(
    () => new Set(objectTypes.filter((t) => !hiddenObjectTypes.has(t))),
    [objectTypes, hiddenObjectTypes],
  );
  return (
    <Card className="bg-(--color-panel-translucent) backdrop-blur-sm shadow-md py-1.5! px-2! w-55">
      <div className="flex items-center gap-1 mb-2">
        <div className="flex items-center rounded-md border border-(--gray-6) overflow-hidden">
          <SegButton
            active={direction === "LR"}
            title="Horizontal layout"
            onClick={() => onDirectionChange("LR")}
            disabled={fixed.direction}
          >
            <PiArrowRight />
          </SegButton>
          <SegButton
            active={direction === "TB"}
            title="Vertical layout"
            onClick={() => onDirectionChange("TB")}
            disabled={fixed.direction}
          >
            <PiArrowDown />
          </SegButton>
        </div>
        <div className="flex items-center rounded-md border border-(--gray-6) overflow-hidden">
          <SegButton
            active={!textLabels}
            title="Show object involvement as dots"
            onClick={() => onTextLabelsChange(false)}
            disabled={fixed.textLabels}
          >
            •••
          </SegButton>
          <SegButton
            active={textLabels}
            title="Show object involvement as ∀/ALL()/ANY() text"
            onClick={() => onTextLabelsChange(true)}
            disabled={fixed.textLabels}
          >
            ∀
          </SegButton>
        </div>
        <div className="flex-1" />
        <Popover.Root>
          <Popover.Trigger>
            <IconButton size="1" variant="ghost" title="Arc-type filter">
              <PiGearSix />
            </IconButton>
          </Popover.Trigger>
          <Popover.Content width="240px">
            <Text size="1" color="gray" className="block mb-1">
              Hide arc types
            </Text>
            <div className="flex gap-1 flex-wrap">
              {ALL_ARC_TYPES.map((t) => {
                const hidden = hiddenArcTypes.has(t);
                return (
                  <button
                    key={t}
                    type="button"
                    aria-pressed={hidden}
                    onClick={() => onToggleArcType(t)}
                    disabled={fixed.hiddenArcTypes}
                    className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border transition-colors disabled:opacity-60 ${
                      hidden
                        ? "bg-(--gray-3) text-(--gray-8) border-(--gray-6) line-through"
                        : "bg-(--gray-12) text-(--gray-1) border-(--gray-12)"
                    }`}
                  >
                    {t}
                  </button>
                );
              })}
            </div>
          </Popover.Content>
        </Popover.Root>
      </div>

      {objectTypes.length > 0 && (
        <div className="mb-2">
          <Text
            size="1"
            color="gray"
            className="block mb-1 text-[10px] uppercase tracking-wide font-semibold"
          >
            Object types
          </Text>
          <Popover.Root>
            <Popover.Trigger>
              <Button
                size="1"
                variant="soft"
                color="gray"
                className="w-full justify-between"
                disabled={fixed.hiddenObjectTypes}
              >
                {selectedObjectTypes.size}/{objectTypes.length} shown
                <PiCaretDown className="opacity-70" />
              </Button>
            </Popover.Trigger>
            <Popover.Content
              size="1"
              onOpenAutoFocus={(e) => e.preventDefault()}
              style={{ width: 280, zIndex: 50 }}
            >
              <FrequencyPicker
                items={Object.fromEntries(objectTypes.map((t) => [t, objectTypeCounts?.[t] ?? 0]))}
                value={selectedObjectTypes}
                onChange={(next) => onSetHiddenObjectTypes(new Set(objectTypes.filter((t) => !next.has(t))))}
                scope="objectType"
                colorOf={(_scope, key) => objectTypeColor(key)}
                mode="multi"
                searchable
                showBars={hasObjectTypeCounts}
                showCounts={hasObjectTypeCounts}
                showCutoff
                sort={hasObjectTypeCounts ? "count" : "name"}
                emptyText="No object types"
              />
            </Popover.Content>
          </Popover.Root>
        </div>
      )}

      {showActivities && activities.length > 1 && (
        <div className="mb-2">
          <Text
            size="1"
            color="gray"
            className="block mb-1 text-[10px] uppercase tracking-wide font-semibold"
          >
            Activities
          </Text>
          <Popover.Root>
            <Popover.Trigger>
              <Button
                size="1"
                variant="soft"
                color="gray"
                className="w-full justify-between"
                disabled={fixed.hiddenActivities}
              >
                {shownActivityCount}/{activities.length} shown
                <PiCaretDown className="opacity-70" />
              </Button>
            </Popover.Trigger>
            <Popover.Content
              size="1"
              onOpenAutoFocus={(e) => e.preventDefault()}
              style={{ width: 280, zIndex: 50 }}
            >
              <FrequencyPicker
                items={activityItems}
                value={selectedActivities}
                onChange={(next) => onSetHiddenActivities(new Set(activities.filter((a) => !next.has(a))))}
                scope="activity"
                colorOf={(_scope, key) => activityColor(key)}
                mode="multi"
                searchable
                showBars={hasActivityCounts}
                showCounts={hasActivityCounts}
                showCutoff
                sort={hasActivityCounts ? "count" : "name"}
                emptyText="No activities"
              />
            </Popover.Content>
          </Popover.Root>
        </div>
      )}

      <div className="pt-1.5 border-t border-(--gray-a4)">
        <Legend showCombined={showCombined} usedArcTypes={usedArcTypes} />
      </div>

      {arcsCount !== undefined && (
        <div className="mt-1.5 pt-1.5 border-t border-(--gray-a4)">
          <span className="text-[10px] text-(--gray-8) tabular-nums">{arcsCount} arcs</span>
        </div>
      )}
    </Card>
  );
}
