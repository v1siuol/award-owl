// Profiles: whose accounts these are. One Chrome profile can hold several people's accounts, each
// site signed in to one of them at a time (lib/signed-in.js). A profile groups one person's
// accounts; the popup shows one profile at a time, while reminders, the toolbar count and "needs a
// refresh" cover every profile's accounts.
//
// There is always at least one profile. An account belongs to the profile it was first read for
// (record.profile): the current one (storage `currentProfile`), or the one a sign-in waited for.
// A record whose profile is missing or gone belongs to the first. Pure: no chrome.* here.

export const MAX_PROFILES = 8;
export const MAX_PROFILE_NAME = 16;
const DEFAULT_PROFILE = Object.freeze({ id: 'me', name: '我' });
const ID = /^[\w-]{1,32}$/;

export const cleanProfileName = (name) => String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_PROFILE_NAME);
export const isProfileId = (id) => typeof id === 'string' && ID.test(id);

export function normalizeProfiles(input) {
  const seen = new Set();
  const list = [];
  for (const item of Array.isArray(input) ? input : []) {
    if (!isProfileId(item?.id) || seen.has(item.id)) continue;
    seen.add(item.id);
    list.push({ id: item.id, name: cleanProfileName(item.name) || '未命名' });
  }
  return list.length ? list.slice(0, MAX_PROFILES) : [{ ...DEFAULT_PROFILE }];
}

// Position in this snapshot; deleting a profile can renumber later positions.
export const profileSlot = (profiles, id) => (profiles ?? []).findIndex((item) => item.id === id) + 1 || undefined;

const known = (profiles, id) => profiles.some((profile) => profile.id === id);
export const profileIdOf = (record, profiles) => (known(profiles, record?.profile) ? record.profile : profiles[0].id);
export const currentProfileOf = (id, profiles) => (known(profiles, id) ? id : profiles[0].id);
export const profileName = (profiles, id) => profiles?.find((profile) => profile.id === id)?.name ?? null;
export const multipleProfiles = (profiles) => (profiles?.length ?? 0) > 1;

// Every record with its profile written out, so a record keeps its profile when another is added
// first or the first one is deleted. Changes the records in place, like loadState's other fixes.
export function stampProfiles(records, profiles) {
  for (const record of Object.values(records || {})) record.profile = profileIdOf(record, profiles);
  return records;
}

// A name that is not taken: "老婆", then "老婆 2".
export function freeProfileName(profiles, name) {
  const base = cleanProfileName(name);
  if (!base) return null;
  const taken = new Set(profiles.map((profile) => profile.name));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = cleanProfileName(`${base.slice(0, MAX_PROFILE_NAME - String(n).length - 1)} ${n}`);
    if (!taken.has(candidate)) return candidate;
  }
}

// "老婆的" before a member ending, or nothing when there is only one profile to speak of.
export const whoseText = (profiles, id) => (multipleProfiles(profiles) && profileName(profiles, id) ? `${profileName(profiles, id)}的` : '');
