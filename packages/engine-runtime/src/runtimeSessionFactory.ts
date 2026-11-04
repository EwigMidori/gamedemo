import type {
  AnyResolvedCommand,
  AnyRuntimeAction,
  AnyRuntimeCombinedInteraction,
  AnyRuntimeInventoryInteraction,
  AnyRuntimeWorldObjectInteraction,
  RuntimeCombinedInteractionProvider,
  RuntimeCommand,
  RuntimeCommandContext,
  RuntimeCommandInput,
  RuntimeCommandResolver,
  RuntimeDispatchedCommand,
  RuntimeCommandTrigger,
  RuntimeInventoryInteractionProvider,
  RuntimeInventorySelectionProvider,
  RuntimeInventorySlotDescriptor,
  RuntimeProfile,
  RuntimeSessionState,
  RuntimeSpaceState,
  RuntimeSystem,
  RuntimeUiPanel,
  RuntimeWorldObjectDescriptor,
  RuntimeWorldObjectInteractionProvider,
  RuntimeWorldObjectProvider,
  WorldBlueprint,
  WorldTile,
  WorldgenStage
} from "@gamedemo/engine-core";
import type { GameModManifest } from "@gamedemo/mod-api";
import type { RuntimeSession } from "./runtimeTypes";
import { RuntimeWorldBlueprints } from "./worldBlueprints";

interface SessionRegistryLike {
  createInitialState(): RuntimeSessionState;
}

interface RuntimeSessionFactoryInput {
  profile: RuntimeProfile;
  manifests: GameModManifest[];
  content: {
    items: Array<{ id: string }>;
    recipes: Array<{ id: string }>;
    resources: Array<{ id: string }>;
    structures: Array<{ id: string }>;
    terrains: Array<{ id: string }>;
  };
  systems: RuntimeSystem[];
  actions: AnyRuntimeAction[];
  commands: RuntimeCommand[];
  worldgen: WorldgenStage[];
  uiPanels: RuntimeUiPanel[];
  sessionRegistry: SessionRegistryLike;
  commandResolvers: RuntimeCommandResolver[];
  worldObjects: RuntimeWorldObjectProvider[];
  worldObjectInteractions: RuntimeWorldObjectInteractionProvider[];
  inventorySelections: RuntimeInventorySelectionProvider[];
  inventoryInteractions: RuntimeInventoryInteractionProvider[];
  combinedInteractions: RuntimeCombinedInteractionProvider[];
  initialState?: RuntimeSessionState;
}

const worldTileSnapshotKey = Symbol("worldTileSnapshot");
const worldTileCloneCountKey = Symbol("worldTileCloneCount");
const defaultSpaceId = "space:overworld";

type WorldWithSnapshotCache = WorldBlueprint & {
  [worldTileSnapshotKey]?: WorldTile[];
  [worldTileCloneCountKey]?: number;
};

function cloneWorldBlueprint(world: WorldBlueprint): WorldBlueprint {
  const cachedWorld = world as WorldWithSnapshotCache;
  const cachedTiles = cachedWorld[worldTileSnapshotKey] ?? [];
  const cachedCount = cachedWorld[worldTileCloneCountKey] ?? 0;
  if (cachedCount < world.tiles.length) {
    const nextTiles = cachedTiles.slice();
    for (let index = cachedCount; index < world.tiles.length; index += 1) {
      nextTiles.push({ ...world.tiles[index] });
    }
    cachedWorld[worldTileSnapshotKey] = nextTiles;
    cachedWorld[worldTileCloneCountKey] = world.tiles.length;
  }
  return {
    originX: world.originX,
    originY: world.originY,
    width: world.width,
    height: world.height,
    tiles: (cachedWorld[worldTileSnapshotKey] ?? []).slice()
  };
}

function cloneSpaceState(space: RuntimeSpaceState): RuntimeSpaceState {
  return {
    world: cloneWorldBlueprint(space.world),
    resources: space.resources.map((entry) => ({ ...entry })),
    placedStructures: space.placedStructures.map((entry) => ({
      ...entry,
      inventory: entry.inventory?.map((inventoryEntry) => ({ ...inventoryEntry })) ?? null
    })),
    plantedResources: space.plantedResources?.map((entry) => ({ ...entry })) ?? [],
    droppedItems: space.droppedItems?.map((entry) => ({ ...entry })) ?? [],
    flags: space.flags ? { ...space.flags } : undefined
  };
}

function synchronizeActiveSpace(state: RuntimeSessionState): RuntimeSpaceState {
  state.activeSpaceId ||= state.player.spaceId ?? defaultSpaceId;
  state.player.spaceId = state.activeSpaceId;
  const existingActiveSpace = state.spaces[state.activeSpaceId];
  if (existingActiveSpace) {
    existingActiveSpace.world = state.world;
    existingActiveSpace.resources = state.resources;
    existingActiveSpace.placedStructures = state.placedStructures;
    existingActiveSpace.plantedResources = state.plantedResources ?? [];
    existingActiveSpace.droppedItems = state.droppedItems ?? [];
  }
  const activeSpace = state.spaces[state.activeSpaceId] ?? {
    world: state.world,
    resources: state.resources,
    placedStructures: state.placedStructures,
    plantedResources: state.plantedResources ?? [],
    droppedItems: state.droppedItems ?? [],
    flags: {}
  };
  state.spaces[state.activeSpaceId] = activeSpace;
  state.world = activeSpace.world;
  state.resources = activeSpace.resources;
  state.placedStructures = activeSpace.placedStructures;
  state.plantedResources = activeSpace.plantedResources ?? [];
  state.droppedItems = activeSpace.droppedItems ?? [];
  return activeSpace;
}

function hydrateSessionState(
  state: RuntimeSessionState,
  generatedWorld: WorldBlueprint
): RuntimeSessionState {
  const normalized: RuntimeSessionState = {
    ...state,
    activeSpaceId: state.activeSpaceId ?? state.player.spaceId ?? defaultSpaceId,
    spaces: { ...(state.spaces ?? {}) },
    modState: state.modState ? { ...state.modState } : {},
    nextStructureId: state.nextStructureId ?? 1
  };

  if (!normalized.spaces[normalized.activeSpaceId]) {
    normalized.spaces[normalized.activeSpaceId] = {
      world: normalized.world ?? generatedWorld,
      resources: normalized.resources ?? [],
      placedStructures: normalized.placedStructures ?? [],
      plantedResources: normalized.plantedResources ?? [],
      droppedItems: normalized.droppedItems ?? [],
      flags: {}
    };
  }

  const activeSpace = synchronizeActiveSpace(normalized);
  if (activeSpace.world.width === 0 || activeSpace.world.height === 0 || activeSpace.world.tiles.length === 0) {
    activeSpace.world = cloneWorldBlueprint(generatedWorld);
    synchronizeActiveSpace(normalized);
  }

  return normalized;
}

function cloneSessionState(state: RuntimeSessionState): RuntimeSessionState {
  const cloned: RuntimeSessionState = {
    ...state,
    spaces: Object.fromEntries(
      Object.entries(state.spaces ?? {}).map(([spaceId, space]) => [spaceId, cloneSpaceState(space)])
    ),
    modState: state.modState ? { ...state.modState } : {},
    world: cloneWorldBlueprint(state.world),
    player: {
      ...state.player,
      movementInput: state.player.movementInput
        ? {
            ...state.player.movementInput,
            lastTapAt: { ...state.player.movementInput.lastTapAt }
          }
        : undefined,
      motion: state.player.motion ? { ...state.player.motion } : null,
      moveTarget: state.player.moveTarget ? { ...state.player.moveTarget } : null,
      movePath: (state.player.movePath ?? []).map((step) => ({ ...step }))
    },
    needs: { ...state.needs },
    inventory: state.inventory.map((entry) => ({ ...entry })),
    resources: (state.resources ?? []).map((entry) => ({ ...entry })),
    placedStructures: state.placedStructures.map((entry) => ({
      ...entry,
      inventory: entry.inventory?.map((inventoryEntry) => ({ ...inventoryEntry })) ?? null
    })),
    plantedResources: state.plantedResources?.map((entry) => ({ ...entry })) ?? [],
    droppedItems: state.droppedItems?.map((entry) => ({ ...entry })) ?? [],
    logs: [...state.logs]
  };
  synchronizeActiveSpace(cloned);
  return cloned;
}

function normalizeCommandInput(
  input?: RuntimeCommandTrigger | Partial<RuntimeCommandInput>
): RuntimeCommandInput {
  if (!input) {
    return {
      trigger: "ui",
      pointerTile: null,
      selectedSlot: null,
      focusedResourceId: null,
      focusedStructureId: null
    };
  }
  if (typeof input === "string") {
    return {
      trigger: input,
      pointerTile: null,
      selectedSlot: null,
      focusedResourceId: null,
      focusedStructureId: null
    };
  }
  return {
    trigger: input.trigger ?? "ui",
    pointerTile: input.pointerTile ?? null,
    selectedSlot: input.selectedSlot ?? null,
    focusedResourceId: input.focusedResourceId ?? null,
    focusedStructureId: input.focusedStructureId ?? null
  };
}

function createRuntimeStub(input: RuntimeSessionFactoryInput) {
  return {
    profile: input.profile,
    manifests: input.manifests,
    content: input.content,
    systems: input.systems,
    actions: input.actions,
    commands: input.commands,
    worldgen: input.worldgen,
    uiPanels: input.uiPanels,
    createSession() {
      throw new Error("Nested session creation is unavailable.");
    }
  };
}

function sortAndDeduplicateCommands<T extends { id: string; priority?: number }>(commands: T[]): T[] {
  const seen = new Set<string>();
  return commands
    .sort((left, right) => (right.priority ?? 0) - (left.priority ?? 0))
    .filter((command) => {
      if (seen.has(command.id)) return false;
      seen.add(command.id);
      return true;
    });
}

function create(input: RuntimeSessionFactoryInput): RuntimeSession {
  const generatedWorld = RuntimeWorldBlueprints.build(createRuntimeStub(input), 96, 96);
  const state = hydrateSessionState(
    input.initialState ? ({ ...input.initialState } as RuntimeSessionState) : input.sessionRegistry.createInitialState(),
    generatedWorld
  );

  if (!input.initialState && state.player.x === 3 && state.player.y === 3) {
    state.player.x = state.world.originX + Math.floor(state.world.width * 0.5);
    state.player.y = state.world.originY + Math.floor(state.world.height * 0.5);
  }

  const createCommandContext = (
    runtimeInput?: RuntimeCommandTrigger | Partial<RuntimeCommandInput>
  ): RuntimeCommandContext => {
    const normalizedInput = normalizeCommandInput(runtimeInput);
    return {
      content: input.content,
      session: cloneSessionState(state),
      ...normalizedInput
    };
  };

  const resolveCommands = (
    runtimeInput?: RuntimeCommandTrigger | Partial<RuntimeCommandInput>
  ): AnyResolvedCommand[] => {
    const context = createCommandContext(runtimeInput);
    return sortAndDeduplicateCommands(
      input.commandResolvers.flatMap((resolver) => resolver.resolve(context))
    );
  };

  const inspectWorldObject = (
    runtimeInput?: RuntimeCommandTrigger | Partial<RuntimeCommandInput>
  ): RuntimeWorldObjectDescriptor | null => {
    const context = createCommandContext(runtimeInput);

    for (const provider of input.worldObjects) {
      const descriptor = provider.inspect(context);
      if (descriptor) return descriptor;
    }

    return null;
  };

  const resolveWorldObjectInteractions = (
    runtimeInput?: RuntimeCommandTrigger | Partial<RuntimeCommandInput>
  ): AnyRuntimeWorldObjectInteraction[] => {
    const context = createCommandContext(runtimeInput);
    const object = inspectWorldObject(runtimeInput);
    if (!object) return [];

    return sortAndDeduplicateCommands(
      input.worldObjectInteractions.flatMap((provider) => provider.collect({
        ...context,
        object
      }))
    );
  };

  const inspectSelectedInventorySlot = (
    runtimeInput?: RuntimeCommandTrigger | Partial<RuntimeCommandInput>
  ): RuntimeInventorySlotDescriptor | null => {
    const context = createCommandContext(runtimeInput);
    if (context.selectedSlot === null || context.selectedSlot === undefined) {
      return null;
    }

    const entry = context.session.inventory[context.selectedSlot];
    if (!entry) {
      return null;
    }

    for (const provider of input.inventorySelections) {
      const descriptor = provider.inspect({
        ...context,
        slotIndex: context.selectedSlot,
        entry
      });
      if (descriptor) return descriptor;
    }

    return null;
  };

  const resolveSelectedInventoryInteractions = (
    runtimeInput?: RuntimeCommandTrigger | Partial<RuntimeCommandInput>
  ): AnyRuntimeInventoryInteraction[] => {
    const context = createCommandContext(runtimeInput);
    const descriptor = inspectSelectedInventorySlot(runtimeInput);
    if (!descriptor || context.selectedSlot === null || context.selectedSlot === undefined) {
      return [];
    }

    const entry = context.session.inventory[context.selectedSlot];
    if (!entry) {
      return [];
    }

    return sortAndDeduplicateCommands(
      input.inventoryInteractions.flatMap((provider) => provider.collect({
        ...context,
        slotIndex: context.selectedSlot,
        entry,
        descriptor
      }))
    );
  };

  const resolveCombinedInteractions = (
    runtimeInput?: RuntimeCommandTrigger | Partial<RuntimeCommandInput>
  ): AnyRuntimeCombinedInteraction[] => {
    const context = createCommandContext(runtimeInput);
    const descriptor = inspectSelectedInventorySlot(runtimeInput);
    const object = inspectWorldObject(runtimeInput);
    if (
      !descriptor ||
      !object ||
      context.selectedSlot === null ||
      context.selectedSlot === undefined
    ) {
      return [];
    }

    const entry = context.session.inventory[context.selectedSlot];
    if (!entry) {
      return [];
    }

    return sortAndDeduplicateCommands(
      input.combinedInteractions.flatMap((provider) => provider.collect({
        ...context,
        slotIndex: context.selectedSlot,
        entry,
        descriptor,
        object
      }))
    );
  };

  return {
    tick(deltaSeconds) {
      synchronizeActiveSpace(state);
      for (const system of input.systems) {
        system.run?.({ deltaSeconds, state, content: input.content });
      }
      synchronizeActiveSpace(state);
      return cloneSessionState(state);
    },
    dispatchAction(actionId, command) {
      synchronizeActiveSpace(state);
      const action = input.actions.find((entry) => entry.id === actionId);
      if (!action) {
        return { ok: false, message: `Unknown action: ${actionId}` };
      }
      const result = action.execute({
        state,
        content: input.content,
        command
      });
      synchronizeActiveSpace(state);
      state.logs.push(result.message);
      return result;
    },
    resolveCommands(runtimeInput) {
      return resolveCommands(runtimeInput);
    },
    executeCommand(commandId, runtimeInput) {
      const normalizedInput = normalizeCommandInput(runtimeInput);
      const command = [
        ...resolveCombinedInteractions(normalizedInput),
        ...resolveSelectedInventoryInteractions(normalizedInput),
        ...resolveWorldObjectInteractions(normalizedInput),
        ...resolveCommands(normalizedInput)
      ].find((entry) => entry.id === commandId);
      if (!command) {
        return { ok: false, message: `Unknown command: ${commandId}` };
      }
      if (!command.enabled) {
        return {
          ok: false,
          message: command.reasonDisabled ?? `${command.label} is unavailable.`
        };
      }
      return this.dispatchAction(command.actionId, {
        id: command.id,
        trigger: normalizedInput.trigger,
        payload: command.payload
      });
    },
    inspectWorldObject(runtimeInput) {
      return inspectWorldObject(runtimeInput);
    },
    inspectSelectedInventorySlot(runtimeInput) {
      return inspectSelectedInventorySlot(runtimeInput);
    },
    resolveCombinedInteractions(runtimeInput) {
      return resolveCombinedInteractions(runtimeInput);
    },
    resolveSelectedInventoryInteractions(runtimeInput) {
      return resolveSelectedInventoryInteractions(runtimeInput);
    },
    resolveWorldObjectInteractions(runtimeInput) {
      return resolveWorldObjectInteractions(runtimeInput);
    },
    snapshot() {
      return cloneSessionState(state);
    }
  };
}

export const RuntimeSessionFactory = {
  create
};
