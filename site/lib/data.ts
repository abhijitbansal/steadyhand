import "server-only";
import ownerData from "@/data/owner.json";
import sharedData from "@/data/shared.json";
import publicData from "@/data/public.json";
import type { OwnerBundle, PublicBundle, SharedBundle, Tier } from "./types";

// Owner and shared bundles are only ever read here, server-side, per request.
export function loadBundle(tier: "owner"): OwnerBundle;
export function loadBundle(tier: "shared"): SharedBundle;
export function loadBundle(tier: Tier): OwnerBundle | SharedBundle;
export function loadBundle(tier: Tier): OwnerBundle | SharedBundle {
  return tier === "owner" ? (ownerData as unknown as OwnerBundle) : (sharedData as unknown as SharedBundle);
}

export const publicBundle = publicData as unknown as PublicBundle;
