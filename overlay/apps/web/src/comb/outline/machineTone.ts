import type { CombMachineColorSlot } from "../types";

const REMOTE_SLOTS = [1, 2, 3, 4, 5] as const satisfies ReadonlyArray<CombMachineColorSlot>;

const TONE_CLASS: Readonly<Record<CombMachineColorSlot, string>> = {
  0: "comb-machine-local",
  1: "comb-machine-1",
  2: "comb-machine-2",
  3: "comb-machine-3",
  4: "comb-machine-4",
  5: "comb-machine-5",
};

/**
 * One color slot per machine. Pass the whole catalog and never a filtered list, since a remote
 * machine's slot is its place among the sorted ids. A sixth remote machine shares the first slot.
 */
export function assignMachineColorSlots(
  environmentIds: ReadonlyArray<string>,
  localEnvironmentId: string | null,
): ReadonlyMap<string, CombMachineColorSlot> {
  const slots = new Map<string, CombMachineColorSlot>();
  let remotes = 0;
  // Sorted by code unit, as a locale could order the same ids differently on another device.
  for (const id of [...new Set(environmentIds)].toSorted()) {
    if (id === localEnvironmentId) {
      slots.set(id, 0);
      continue;
    }
    slots.set(id, REMOTE_SLOTS[remotes % REMOTE_SLOTS.length]!);
    remotes += 1;
  }
  return slots;
}

/** The class in `comb.css` that colors a machine's icon. */
export function machineToneClass(slot: CombMachineColorSlot): string {
  return TONE_CLASS[slot];
}
