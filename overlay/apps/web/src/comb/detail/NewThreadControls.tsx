/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  FolderIcon,
  GitBranchIcon,
  ListTodoIcon,
  SlidersHorizontalIcon,
} from "lucide-react";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { Button } from "../../components/ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../../components/ui/combobox";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../../components/ui/menu";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { useEnvironmentLabel } from "../../state/environments";
import type { FleetProvider, FleetSelectedModel } from "../fleetProviders";
import {
  type LaunchEnvMode,
  type LaunchInteractionMode,
  launchProjectKey,
  type LaunchTargetResolution,
} from "../launch/resolveLaunchTarget";
import type { LiveLaunchWorkspace } from "../launch/useLaunchWorkspace";
import type { ModelCapacityOf } from "./accountCapacity";
import { BaseBranchMenu } from "./BaseBranchMenu";
import { FleetModelMenu } from "./FleetModelMenu";

/** Where the project is: its machine, then its folder. */
function ProjectLocation({ project }: { readonly project: EnvironmentProject }) {
  const machine = useEnvironmentLabel(project.environmentId);
  return (
    <>
      {machine === null ? null : (
        <>
          <bdi>{machine}</bdi>
          {" · "}
        </>
      )}
      <bdi dir="ltr">{project.workspaceRoot}</bdi>
    </>
  );
}

const searchText = (project: EnvironmentProject) => `${project.title}\n${project.workspaceRoot}`;

function ProjectPicker({
  projects,
  selected,
  disabled,
  onSelect,
}: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly selected: EnvironmentProject | null;
  readonly disabled: boolean;
  readonly onSelect: (project: EnvironmentProject) => void;
}) {
  const live = projects.filter((project) => project.archivedAt == null);
  const titles = live.map((project) => project.title);
  const isAmbiguous = (title: string) => titles.indexOf(title) !== titles.lastIndexOf(title);
  return (
    <Combobox
      items={live}
      autoHighlight
      itemToStringLabel={searchText}
      itemToStringValue={launchProjectKey}
      isItemEqualToValue={(a, b) => launchProjectKey(a) === launchProjectKey(b)}
      value={selected}
      onValueChange={(project) => {
        if (project !== null) onSelect(project);
      }}
    >
      <SharedTooltipTrigger
        label={selected === null ? "Select a project" : <ProjectLocation project={selected} />}
        side="top"
        render={
          <ComboboxTrigger
            disabled={disabled}
            render={
              <Button
                type="button"
                size="xs"
                variant={selected === null ? "warning-outline" : "ghost-muted"}
                aria-label={selected === null ? "Select a project" : `Project: ${selected.title}`}
              />
            }
          />
        }
      >
        {selected === null ? (
          "Select project…"
        ) : (
          <>
            <ProjectFavicon project={selected} className="size-3.5 shrink-0" />
            <span dir="auto" className="max-w-28 truncate text-foreground/90 @sm:max-w-36">
              {selected.title}
            </span>
          </>
        )}
        <ChevronDownIcon aria-hidden className="size-3 shrink-0 opacity-60" />
      </SharedTooltipTrigger>
      <ComboboxPopup side="top" aria-label="Project for the new thread" className="w-80">
        <ComboboxSearchInput aria-label="Search projects" placeholder="Search projects…" />
        <ComboboxEmpty>
          {live.length === 0 ? "No projects yet" : "No matching projects"}
        </ComboboxEmpty>
        <ComboboxList>
          {(project: EnvironmentProject) => (
            <ComboboxItem key={launchProjectKey(project)} value={project}>
              <ProjectFavicon project={project} className="size-3.5 shrink-0" defer />
              <span className="flex min-w-0 flex-1 flex-col text-xs">
                <span dir="auto" className="truncate">
                  {project.title}
                </span>
                {isAmbiguous(project.title) ? (
                  <span dir="ltr" className="truncate text-2xs text-muted-foreground">
                    <ProjectLocation project={project} />
                  </span>
                ) : null}
              </span>
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

export interface NewThreadControlsProps {
  readonly busy: boolean;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly selectedProject: EnvironmentProject | null;
  readonly resolution: LaunchTargetResolution;
  readonly workspace: LiveLaunchWorkspace | null;
  readonly providers: ReadonlyArray<FleetProvider>;
  readonly capacityOf: ModelCapacityOf;
  readonly selectedModel: FleetSelectedModel | null;
  /** What the user picked, or null for the project's default. */
  readonly envMode: LaunchEnvMode | null;
  readonly baseBranch: string | null;
  readonly interactionMode: LaunchInteractionMode;
  readonly onSelectProject: (project: EnvironmentProject) => void;
  readonly onSelectModel: (instanceId: string, model: string) => void;
  readonly onSelectEnvMode: (mode: LaunchEnvMode) => void;
  readonly onSelectBaseBranch: (branch: string) => void;
  readonly onSelectInteractionMode: (mode: LaunchInteractionMode) => void;
}

/** What the launch would use, which can differ from what was picked, or null while unknown. */
function shownWorkspace({
  resolution,
  envMode,
  baseBranch,
  workspace,
}: Pick<NewThreadControlsProps, "resolution" | "envMode" | "baseBranch" | "workspace">) {
  if (resolution.status === "ready") {
    const { target } = resolution;
    return {
      mode: target.envMode,
      branch: target.branch ?? target.plainProjectBaseBranch ?? null,
      needsBranch: false,
    };
  }
  const needsBranch = resolution.status === "blocked" && resolution.code === "missing-base-branch";
  return {
    mode: needsBranch ? ("worktree" as const) : envMode,
    branch: needsBranch ? null : (baseBranch ?? workspace?.defaultBaseBranch ?? null),
    needsBranch,
  };
}

type ShownWorkspace = ReturnType<typeof shownWorkspace>;

function workspaceLabel({ mode, branch, needsBranch }: ShownWorkspace): string {
  if (mode === null) return "Workspace";
  if (mode === "local") return "Local";
  if (needsBranch) return "Worktree · pick a base";
  return branch === null ? "Worktree" : `Worktree · ${branch}`;
}

function WorkspaceItems({
  shown,
  workspace,
  onSelectEnvMode,
  onSelectBaseBranch,
}: { readonly shown: ShownWorkspace } & Pick<
  NewThreadControlsProps,
  "workspace" | "onSelectEnvMode" | "onSelectBaseBranch"
>) {
  const noRepository = workspace?.isGitRepo === false && !workspace.tracksGitRepositories;
  return (
    <>
      <MenuRadioGroup
        value={shown.mode ?? ""}
        onValueChange={(value: string) => {
          if (value === "local" || value === "worktree") onSelectEnvMode(value);
        }}
      >
        <MenuGroupLabel>Workspace</MenuGroupLabel>
        <MenuRadioItem value="local" closeOnClick>
          Local
        </MenuRadioItem>
        {/* Stays open for the base branch below. */}
        <MenuRadioItem value="worktree" disabled={noRepository}>
          {noRepository ? "Worktree (no Git repository)" : "Worktree"}
        </MenuRadioItem>
      </MenuRadioGroup>
      {shown.mode === "worktree" && workspace !== null && workspace.isGitRepo !== false ? (
        <>
          <MenuSeparator />
          <BaseBranchMenu
            key={workspace.projectKey}
            target={workspace.branchesTarget}
            selected={shown.branch}
            onSelect={onSelectBaseBranch}
          />
        </>
      ) : null}
    </>
  );
}

/** The project, model and workspace a new thread starts with. Needs a `@container` around it. */
export function NewThreadControls(props: NewThreadControlsProps) {
  const { busy, resolution, workspace, selectedProject, interactionMode } = props;
  const { onSelectEnvMode, onSelectBaseBranch, onSelectInteractionMode } = props;
  const shown = shownWorkspace(props);
  const label = workspaceLabel(shown);
  const planning = interactionMode === "plan";
  // A plan that the provider cannot make blocks the send, so it must stay possible to turn off.
  const offersPlan =
    planning || (resolution.status === "ready" && resolution.target.providerSupportsPlan);
  const togglePlan = () => onSelectInteractionMode(planning ? "default" : "plan");
  const disabled = busy || selectedProject === null;
  const variant = shown.needsBranch ? "warning-outline" : "ghost-muted";
  const WorkspaceIcon = shown.mode === "worktree" ? GitBranchIcon : FolderIcon;
  const workspaceItems = (
    <WorkspaceItems
      shown={shown}
      workspace={workspace}
      onSelectEnvMode={onSelectEnvMode}
      onSelectBaseBranch={onSelectBaseBranch}
    />
  );

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      <ProjectPicker
        projects={props.projects}
        selected={selectedProject}
        disabled={busy}
        onSelect={props.onSelectProject}
      />
      <FleetModelMenu
        providers={props.providers}
        capacityOf={props.capacityOf}
        selectedModel={props.selectedModel}
        disabled={busy}
        onSelect={props.onSelectModel}
      />

      <div className="flex min-w-0 items-center gap-1 @max-[34rem]:hidden">
        <Menu>
          <MenuTrigger
            render={
              <Button
                type="button"
                size="xs"
                variant={variant}
                disabled={disabled}
                aria-label={`Workspace: ${label}`}
              />
            }
          >
            <WorkspaceIcon aria-hidden />
            <span dir="ltr" className="max-w-44 truncate">
              {label}
            </span>
            <ChevronDownIcon aria-hidden className="size-3 shrink-0 opacity-60" />
          </MenuTrigger>
          <MenuPopup align="start" side="top" className="w-64">
            {workspaceItems}
          </MenuPopup>
        </Menu>
        {offersPlan ? (
          <SharedTooltipTrigger
            label={
              planning ? "Plan mode: plans before it edits" : "Default mode: turn on to plan first"
            }
            side="top"
            render={
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                aria-pressed={planning}
                data-pressed={planning ? "" : undefined}
                disabled={busy}
                onClick={togglePlan}
              />
            }
          >
            <ListTodoIcon aria-hidden />
            Plan
          </SharedTooltipTrigger>
        ) : null}
      </div>

      <div className="hidden @max-[34rem]:flex">
        <Menu>
          <MenuTrigger
            render={<Button type="button" size="xs" variant={variant} disabled={disabled} />}
          >
            <SlidersHorizontalIcon aria-hidden />
            Options
          </MenuTrigger>
          <MenuPopup align="start" side="top" className="w-64">
            {workspaceItems}
            {offersPlan ? (
              <>
                <MenuSeparator />
                <MenuGroup>
                  <MenuGroupLabel>Mode</MenuGroupLabel>
                  <MenuCheckboxItem checked={planning} onCheckedChange={togglePlan}>
                    Plan before editing
                  </MenuCheckboxItem>
                </MenuGroup>
              </>
            ) : null}
          </MenuPopup>
        </Menu>
      </div>
    </div>
  );
}

/** Where the thread would start, and the way into the app's own composer. */
export function NewThreadHeader({
  project,
  busy,
  onOpenFullDraft,
}: {
  readonly project: EnvironmentProject | null;
  readonly busy: boolean;
  readonly onOpenFullDraft: () => void;
}) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2">
      {project === null ? null : (
        <span dir="ltr" className="min-w-0 truncate px-1 text-2xs text-(--comb-capacity-ink)">
          <ProjectLocation project={project} />
        </span>
      )}
      <SharedTooltipTrigger
        label="Open in full draft composer"
        side="top"
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            disabled={busy}
            onClick={onOpenFullDraft}
          />
        }
      >
        Full draft
        <ArrowUpRightIcon aria-hidden />
      </SharedTooltipTrigger>
    </div>
  );
}
