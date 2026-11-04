import {
  MOD_API_VERSION,
  RuntimePayload,
  type PlacedStructure,
  type ResourceNode,
  type RuntimeAction,
  type RuntimeActionResult,
  type RuntimeSessionState,
  type RuntimeSpaceState,
  type RuntimeSystem,
  type RuntimeWorldObjectInteractionProvider,
  type RuntimeWorldObjectProvider,
  type WorldBlueprint
} from "@gamedemo/engine-core";
import { RuntimeWorldBlueprints } from "@gamedemo/engine-runtime";
import type { GameModModule } from "@gamedemo/mod-api";
import { PlayerDomain } from "@gamedemo/mod-core-player";
import { VanillaWorldSeed } from "@gamedemo/vanilla-domain";
import typia from "typia";

const PORTAL_STRUCTURE_ID = "portal:gateway";
const PORTAL_MOD_STATE_KEY = "portal:state";
const OVERWORLD_SPACE_ID = "space:overworld";

interface TilePoint {
  x: number;
  y: number;
}

interface PortalLink {
  pairId: string;
  targetSpaceId: string;
  targetX: number;
  targetY: number;
}

interface PortalPairRecord {
  id: string;
  overworldSpaceId: string;
  overworldPortalId: string;
  riftSpaceId: string;
  riftPortalId: string;
  width: number;
  height: number;
}

interface PortalModState {
  initialized: boolean;
  nextPairId: number;
  links: Record<string, PortalLink>;
  pairs: Record<string, PortalPairRecord>;
}

const validatePortalStructurePayload = typia.createValidate<{
  structureId: string;
}>();

class PortalDomain {
  private readonly seed = new VanillaWorldSeed();

  ensurePortalNetwork(state: RuntimeSessionState): RuntimeActionResult | null {
    const portalState = this.portalState(state);
    if (portalState.initialized) {
      return null;
    }
    const created = this.spawnPortalPair(state);
    if (!created) {
      return {
        ok: false,
        message: "Portal mod enabled, but no valid spawn tile was found in the overworld."
      };
    }
    portalState.initialized = true;
    return {
      ok: true,
      message: "A portal tears open somewhere in the overworld."
    };
  }

  debugSpawnPortal(state: RuntimeSessionState): RuntimeActionResult {
    const created = this.spawnPortalPair(state);
    if (!created) {
      return { ok: false, message: "Failed to spawn a portal pair in the overworld." };
    }
    return { ok: true, message: "Spawned a new portal pair." };
  }

  enterPortal(state: RuntimeSessionState, structureId: string): RuntimeActionResult {
    const link = this.portalState(state).links[structureId];
    if (!link) {
      return { ok: false, message: "This portal is unstable and leads nowhere." };
    }
    const targetSpace = state.spaces[link.targetSpaceId];
    if (!targetSpace) {
      return { ok: false, message: "The destination space does not exist." };
    }
    state.activeSpaceId = link.targetSpaceId;
    state.player.spaceId = link.targetSpaceId;
    state.player.x = link.targetX;
    state.player.y = link.targetY;
    PlayerDomain.clearMoveState(state.player);
    return {
      ok: true,
      message: link.targetSpaceId === OVERWORLD_SPACE_ID
        ? "You step back out of the rift."
        : "You pass through the portal into the rift."
    };
  }

  portalSummary(state: RuntimeSessionState, structureId: string): string {
    const link = this.portalState(state).links[structureId];
    if (!link) {
      return "An unstable portal.";
    }
    const pair = this.portalState(state).pairs[link.pairId];
    if (!pair) {
      return "A dormant portal.";
    }
    const destinationLabel = link.targetSpaceId === OVERWORLD_SPACE_ID ? "overworld" : "rift";
    return `Leads to ${destinationLabel} space ${pair.width}x${pair.height}.`;
  }

  canUsePortal(state: RuntimeSessionState, structure: PlacedStructure): boolean {
    const playerTile = PlayerDomain.currentTile(state.player);
    return PlayerDomain.isAdjacentTile(playerTile.x, playerTile.y, structure.x, structure.y);
  }

  isPortalStructure(structure: PlacedStructure | null): structure is PlacedStructure {
    return structure?.structureId === PORTAL_STRUCTURE_ID;
  }

  private spawnPortalPair(state: RuntimeSessionState): boolean {
    const overworld = state.spaces[OVERWORLD_SPACE_ID];
    if (!overworld) {
      return false;
    }
    const overworldPortalTile = this.pickPortalTile(overworld);
    if (!overworldPortalTile) {
      return false;
    }

    const size = this.rollRiftSize();
    const pairId = `pair:${this.portalState(state).nextPairId++}`;
    const riftSpaceId = `space:rift:${pairId}`;
    const riftSpace = this.createRiftSpace(size.width, size.height);
    state.spaces[riftSpaceId] = riftSpace;

    const overworldPortal = this.addPortalStructure(state, OVERWORLD_SPACE_ID, overworldPortalTile.x, overworldPortalTile.y);
    const riftPortalTile = {
      x: riftSpace.world.originX + Math.floor(riftSpace.world.width * 0.5),
      y: riftSpace.world.originY + Math.floor(riftSpace.world.height * 0.5)
    };
    const riftPortal = this.addPortalStructure(state, riftSpaceId, riftPortalTile.x, riftPortalTile.y);
    if (!overworldPortal || !riftPortal) {
      return false;
    }

    this.portalState(state).pairs[pairId] = {
      id: pairId,
      overworldSpaceId: OVERWORLD_SPACE_ID,
      overworldPortalId: overworldPortal.id,
      riftSpaceId,
      riftPortalId: riftPortal.id,
      width: size.width,
      height: size.height
    };
    this.portalState(state).links[overworldPortal.id] = {
      pairId,
      targetSpaceId: riftSpaceId,
      targetX: riftPortalTile.x,
      targetY: riftPortalTile.y
    };
    this.portalState(state).links[riftPortal.id] = {
      pairId,
      targetSpaceId: OVERWORLD_SPACE_ID,
      targetX: overworldPortalTile.x,
      targetY: overworldPortalTile.y
    };
    return true;
  }

  private createRiftSpace(width: number, height: number): RuntimeSpaceState {
    const blueprint = RuntimeWorldBlueprints.createEmpty(width, height, "core:dirt");
    const world: WorldBlueprint = {
      ...blueprint,
      tiles: blueprint.tiles.map((tile) => ({
        ...tile,
        terrainId: this.riftTerrainAt(tile.x, tile.y)
      }))
    };
    const resources = this.seedRiftResources(world);
    return {
      world,
      resources,
      placedStructures: [],
      plantedResources: [],
      droppedItems: [],
      flags: { allowWorldExpansion: false }
    };
  }

  private seedRiftResources(world: WorldBlueprint): ResourceNode[] {
    const resources: ResourceNode[] = [];
    for (const tile of world.tiles) {
      if (tile.terrainId === "core:water") {
        continue;
      }
      const edgeDistance = Math.min(
        tile.x - world.originX,
        tile.y - world.originY,
        world.originX + world.width - 1 - tile.x,
        world.originY + world.height - 1 - tile.y
      );
      if (edgeDistance <= 0) {
        continue;
      }
      const roll = Math.random();
      const resourceId = roll > 0.92
        ? "resource:stone"
        : roll > 0.84
          ? "resource:tree"
          : null;
      if (!resourceId) {
        continue;
      }
      resources.push({
        id: `resource:${tile.x}:${tile.y}`,
        resourceId,
        x: tile.x,
        y: tile.y,
        depleted: false,
        respawnAt: null,
        hitsLeft: resourceId === "resource:stone" ? 3 : null
      });
    }
    return resources;
  }

  private riftTerrainAt(x: number, y: number): string {
    const sample = this.seed.terrainAt(x * 7, y * 7);
    if (sample === "core:water") {
      return "core:sand";
    }
    return sample === "core:grass" ? "core:dirt" : sample;
  }

  private addPortalStructure(
    state: RuntimeSessionState,
    spaceId: string,
    x: number,
    y: number
  ): PlacedStructure | null {
    const space = state.spaces[spaceId];
    if (!space) {
      return null;
    }
    const uniqueId = state.nextStructureId ?? 1;
    state.nextStructureId = uniqueId + 1;
    const structure: PlacedStructure = {
      id: `${PORTAL_STRUCTURE_ID}:${uniqueId}`,
      structureId: PORTAL_STRUCTURE_ID,
      x,
      y,
      isOpen: null,
      autoCloseAt: null,
      growth: null,
      inventory: null
    };
    space.placedStructures.push(structure);
    return structure;
  }

  private pickPortalTile(space: RuntimeSpaceState): TilePoint | null {
    const candidates = space.world.tiles.filter((tile) => {
      if (tile.terrainId === "core:water") {
        return false;
      }
      if (space.placedStructures.some((entry) => entry.x === tile.x && entry.y === tile.y)) {
        return false;
      }
      if (space.resources.some((entry) => !entry.depleted && entry.x === tile.x && entry.y === tile.y)) {
        return false;
      }
      return true;
    });
    if (candidates.length === 0) {
      return null;
    }
    return candidates[Math.floor(Math.random() * candidates.length)] ?? null;
  }

  private rollRiftSize(): { width: number; height: number } {
    const targetArea = this.rollWeightedArea();
    const width = Math.max(3, Math.min(16, Math.round(Math.sqrt(targetArea) * (0.8 + Math.random() * 0.5))));
    const height = Math.max(3, Math.min(16, Math.round(targetArea / width)));
    return { width, height };
  }

  private rollWeightedArea(): number {
    const minArea = 9;
    const maxArea = 256;
    const power = 2.4;
    const roll = Math.random();
    return Math.round(minArea + (maxArea - minArea) * Math.pow(roll, power));
  }

  private portalState(state: RuntimeSessionState): PortalModState {
    state.modState ??= {};
    const existing = state.modState[PORTAL_MOD_STATE_KEY] as PortalModState | undefined;
    if (existing) {
      return existing;
    }
    const created: PortalModState = {
      initialized: false,
      nextPairId: 1,
      links: {},
      pairs: {}
    };
    state.modState[PORTAL_MOD_STATE_KEY] = created;
    return created;
  }
}

const domain = new PortalDomain();

const portalBootstrapSystem: RuntimeSystem = {
  id: "portal:bootstrap",
  phase: "preUpdate",
  description: "Ensures at least one overworld portal exists when the portal mod is enabled.",
  run: ({ state }) => {
    const result = domain.ensurePortalNetwork(state);
    if (result) {
      state.logs.push(result.message);
    }
  }
};

const enterPortalAction: RuntimeAction = {
  id: "portal:enter",
  label: "Enter portal",
  execute({ state, command }): RuntimeActionResult {
    const parsed = RuntimePayload.parse(command?.payload, validatePortalStructurePayload);
    if (!parsed.ok) {
      return { ok: false, message: RuntimePayload.failureMessage("portal:enter") };
    }
    return domain.enterPortal(state, parsed.data.structureId);
  }
};

const debugSpawnPortalAction: RuntimeAction = {
  id: "portal:debug-spawn",
  label: "Spawn debug portal",
  execute({ state }): RuntimeActionResult {
    return domain.debugSpawnPortal(state);
  }
};

const portalProvider: RuntimeWorldObjectProvider = {
  id: "portal:provider",
  inspect(context) {
    const target = context.focusedStructureId
      ? context.session.placedStructures.find((entry) => entry.id === context.focusedStructureId) ?? null
      : null;
    if (!domain.isPortalStructure(target)) {
      return null;
    }
    return {
      id: target.id,
      kind: "structure",
      typeId: target.structureId,
      label: "Portal",
      summary: domain.portalSummary(context.session, target.id),
      x: target.x,
      y: target.y,
      sourceModId: "mod:portal"
    };
  }
};

const portalInteractions: RuntimeWorldObjectInteractionProvider = {
  id: "portal:interactions",
  collect(context) {
    if (context.object.kind !== "structure" || context.object.typeId !== PORTAL_STRUCTURE_ID) {
      return [];
    }
    const target = context.session.placedStructures.find((entry) => entry.id === context.object.id) ?? null;
    if (!target) {
      return [];
    }
    return [{
      id: `portal:enter:${target.id}`,
      label: "Enter portal",
      enabled: domain.canUsePortal(context.session, target),
      reasonDisabled: "Move next to the portal first.",
      binding: "MouseRight",
      actionId: "portal:enter",
      sourceModId: "mod:portal",
      priority: 125,
      payload: { structureId: target.id },
      affordance: "primary",
      targetObjectId: context.object.id,
      targetObjectKind: context.object.kind,
      targetObjectTypeId: context.object.typeId,
      targetObjectLabel: context.object.label,
      presentation: {
        summary: "Step through the portal.",
        detail: domain.portalSummary(context.session, target.id)
      }
    }];
  }
};

export const portalMod: GameModModule = {
  manifest: {
    id: "mod:portal",
    version: "0.1.0",
    apiVersion: MOD_API_VERSION,
    dependsOn: [{ id: "core:base" }, { id: "core:player" }, { id: "core:worldgen" }]
  },
  install(context) {
    context.content.registerStructure({
      id: PORTAL_STRUCTURE_ID,
      label: "Portal",
      blocksMovement: false,
      tags: ["portal", "rift"],
      frame: 34
    });
    context.session.registerBootstrap((state) => {
      state.modState ??= {};
    });
    context.systems.register(portalBootstrapSystem);
    context.actions.register(enterPortalAction);
    context.actions.register(debugSpawnPortalAction);
    context.worldObjects.register(portalProvider);
    context.worldObjectInteractions.register(portalInteractions);
    context.ui.register({
      id: "portal:summary",
      title: "Portal",
      body: "Portals connect the overworld to self-contained rift spaces."
    });
  }
};
