/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { ChevronDownIcon } from "lucide-react";

import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { Button } from "../../components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../../components/ui/menu";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { cn } from "../../lib/utils";
import type { FleetProvider, FleetSelectedModel } from "../fleetProviders";
import { type AccountCapacity, CAPACITY_TONE, type ModelCapacityOf } from "./accountCapacity";

const modelKey = (instanceId: string, model: string) => `${instanceId}\u0000${model}`;

const capacitySummary = (capacity: AccountCapacity) =>
  `${capacity.label}${capacity.resetsIn ? ` · ${capacity.resetsIn}` : ""}`;

export interface FleetModelMenuProps {
  readonly providers: ReadonlyArray<FleetProvider>;
  readonly selectedModel: FleetSelectedModel | null;
  readonly capacityOf: ModelCapacityOf;
  readonly disabled: boolean;
  readonly onSelect: (instanceId: string, model: string) => void;
}

/** Reads its capacity on its own, so a closed menu works out none. */
function CapacityLabel({
  capacityOf,
  instanceId,
  model,
}: {
  readonly capacityOf: ModelCapacityOf;
  readonly instanceId: string;
  readonly model: string | null;
}) {
  const capacity = capacityOf(instanceId, model);
  if (capacity === null) return null;
  const className = cn(
    "ms-auto shrink-0 whitespace-nowrap tabular-nums",
    model !== null && "text-xs",
    CAPACITY_TONE[capacity.tone],
  );
  if (model !== null) return <span className={className}>{capacitySummary(capacity)}</span>;
  return (
    <SharedTooltipTrigger
      label={capacity.detail}
      className="whitespace-pre-line"
      side="right"
      render={<span className={className} />}
    >
      {capacitySummary(capacity)}
    </SharedTooltipTrigger>
  );
}

/** Provider and model selector menu for the Comb composer. */
export function FleetModelMenu({
  providers,
  selectedModel,
  capacityOf,
  disabled,
  onSelect,
}: FleetModelMenuProps) {
  if (providers.length === 0) return null;

  const selectedCapacity =
    selectedModel === null ? null : capacityOf(selectedModel.instanceId, selectedModel.model);

  return (
    <Menu>
      <SharedTooltipTrigger
        label={
          selectedModel === null
            ? "Pick a model"
            : `${selectedModel.accountLabel} · ${selectedModel.modelLabel}${
                selectedCapacity === null ? "" : ` · ${capacitySummary(selectedCapacity)}`
              }`
        }
        side="bottom"
        render={
          <MenuTrigger
            render={
              <Button
                type="button"
                size="xs"
                variant={selectedModel === null ? "warning-outline" : "ghost-muted"}
                disabled={disabled}
                aria-label={
                  selectedModel === null
                    ? "Pick a model"
                    : `Model: ${selectedModel.modelLabel} (${selectedModel.accountLabel})`
                }
              />
            }
          />
        }
      >
        {selectedModel === null ? (
          <span className="max-w-24 truncate">Pick model</span>
        ) : (
          <>
            <ProviderInstanceIcon
              driverKind={selectedModel.provider.driverKind}
              displayName={selectedModel.provider.displayName}
              accentColor={selectedModel.provider.accentColor}
              acpRegistryAgentId={selectedModel.provider.acpRegistryAgentId}
              acpRegistryIconUrl={selectedModel.provider.acpRegistryIconUrl}
              size="compact"
            />
            <span className="max-w-28 truncate text-foreground/90 @sm:max-w-36">
              {selectedModel.modelLabel}
            </span>
          </>
        )}
        <ChevronDownIcon aria-hidden className="size-3 shrink-0 opacity-60" />
      </SharedTooltipTrigger>
      <MenuPopup align="start" className="w-72">
        <div className="max-h-80 overflow-y-auto">
          <MenuRadioGroup
            value={
              selectedModel === null ? "" : modelKey(selectedModel.instanceId, selectedModel.model)
            }
            onValueChange={(value: string) => {
              const sep = value.indexOf("\u0000");
              if (sep <= 0) return;
              onSelect(value.slice(0, sep), value.slice(sep + 1));
            }}
          >
            {providers.map((provider, providerIndex) => {
              return (
                <div key={provider.instanceId}>
                  {providerIndex > 0 ? <MenuSeparator /> : null}
                  <MenuGroup>
                    <MenuGroupLabel>
                      <span className="flex w-full min-w-0 items-center gap-1.5">
                        <ProviderInstanceIcon
                          driverKind={provider.driverKind}
                          displayName={provider.displayName}
                          accentColor={provider.accentColor}
                          acpRegistryAgentId={provider.acpRegistryAgentId}
                          acpRegistryIconUrl={provider.acpRegistryIconUrl}
                          size="compact"
                        />
                        <span className="min-w-0 truncate">{provider.displayName}</span>
                        <CapacityLabel
                          capacityOf={capacityOf}
                          instanceId={provider.instanceId}
                          model={null}
                        />
                      </span>
                    </MenuGroupLabel>
                    {provider.models.map((model) => (
                      <MenuRadioItem
                        key={model.slug}
                        value={modelKey(provider.instanceId, model.slug)}
                        closeOnClick
                      >
                        <span className="flex min-w-0 items-center justify-between gap-2">
                          <span className="min-w-0 flex-1 truncate">{model.label}</span>
                          <CapacityLabel
                            capacityOf={capacityOf}
                            instanceId={provider.instanceId}
                            model={model.slug}
                          />
                          <MenuRadioItemIndicator />
                        </span>
                      </MenuRadioItem>
                    ))}
                  </MenuGroup>
                </div>
              );
            })}
          </MenuRadioGroup>
        </div>
      </MenuPopup>
    </Menu>
  );
}
