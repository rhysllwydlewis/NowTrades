'use strict';

/**
 * Server-side supplier theme helpers. The theme definitions and the effective-
 * theme resolver live in the environment-neutral shared module so the public
 * profile, the inline owner editor and the Profile Customisation page resolve
 * themes identically; this file adds the PATCH mutation builder on top.
 */
const core = require('../public/assets/js/shared/supplier-theme-core');

const {
  CATEGORY_ACCENTS,
  CATEGORY_THEME_FAMILIES,
  DEFAULT_THEME_COLOR,
  HERO_PRESETS,
  HERO_PRESET_ACCENTS,
  HERO_PRESET_GRADIENTS,
  VALID_THEME_MODES,
  normaliseHeroPreset,
  normaliseStoredSupplierTheme,
  normaliseThemeColor,
  normaliseThemeMode,
  resolveCategoryTheme,
  resolveSupplierTheme,
} = core;

const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value || {}, key);

const invalidMutation = error => ({ error, set: {}, unset: {} });
const automaticMutation = () => ({
  set: { themeMode: 'automatic' },
  unset: { themeColor: 1, heroPreset: 1 },
});
const presetMutation = heroPreset => ({
  set: { themeMode: 'preset', heroPreset },
  unset: { themeColor: 1 },
});
const customMutation = themeColor => ({
  set: { themeMode: 'custom', themeColor },
  unset: { heroPreset: 1 },
});

function explicitMutation(mode, preset, color) {
  switch (mode) {
    case 'automatic':
      return automaticMutation();
    case 'preset':
      return preset
        ? presetMutation(preset)
        : invalidMutation('A valid hero preset is required for preset theme mode');
    case 'custom':
      return color
        ? customMutation(color)
        : invalidMutation('A valid six-digit hex colour is required for custom theme mode');
    default:
      return invalidMutation('Invalid theme mode');
  }
}

const isCleared = value => value === null || String(value).trim() === '';

function inferPresetMutation(body, existing, preset) {
  if (!hasOwn(body, 'heroPreset')) {
    return null;
  }
  if (!isCleared(body.heroPreset)) {
    return preset ? presetMutation(preset) : invalidMutation('Invalid hero preset');
  }
  // The inline editor clears the old preset alongside a new custom colour.
  // In that case the colour determines the mode.
  if (hasOwn(body, 'themeColor')) {
    return null;
  }
  return {
    set: { themeMode: normaliseThemeColor(existing.themeColor) ? 'custom' : 'automatic' },
    unset: { heroPreset: 1 },
  };
}

function inferColorMutation(body, existing, color) {
  if (!hasOwn(body, 'themeColor')) {
    return { set: {}, unset: {} };
  }
  const existingPreset = normaliseHeroPreset(existing.heroPreset);
  if (isCleared(body.themeColor)) {
    return {
      set: { themeMode: existingPreset ? 'preset' : 'automatic' },
      unset: { themeColor: 1 },
    };
  }
  if (!color) {
    return invalidMutation('Invalid theme colour');
  }

  // Old and new colour pickers can send their default during an unrelated save.
  // Keep existing automatic/preset behaviour unless a custom colour was saved
  // already or the current request explicitly selected custom mode.
  const implicitDefault =
    (color === DEFAULT_THEME_COLOR || color === '#0B8073') &&
    !normaliseThemeColor(existing.themeColor) &&
    normaliseThemeMode(existing.themeMode) !== 'custom';
  if (!implicitDefault) {
    return customMutation(color);
  }
  return existingPreset
    ? { set: { themeMode: 'preset' }, unset: { themeColor: 1 } }
    : { set: { themeMode: 'automatic' }, unset: { heroPreset: 1, themeColor: 1 } };
}

function buildSupplierThemeMutation(body = {}, existing = {}) {
  const mode = hasOwn(body, 'themeMode') ? normaliseThemeMode(body.themeMode) : null;
  if (hasOwn(body, 'themeMode') && !mode) {
    return invalidMutation('Invalid theme mode');
  }

  const preset = hasOwn(body, 'heroPreset') ? normaliseHeroPreset(body.heroPreset) : null;
  const color = hasOwn(body, 'themeColor') ? normaliseThemeColor(body.themeColor) : null;

  return mode
    ? explicitMutation(mode, preset, color)
    : inferPresetMutation(body, existing, preset) || inferColorMutation(body, existing, color);
}

module.exports = {
  CATEGORY_ACCENTS,
  CATEGORY_THEME_FAMILIES,
  DEFAULT_THEME_COLOR,
  HERO_PRESETS,
  HERO_PRESET_ACCENTS,
  HERO_PRESET_GRADIENTS,
  VALID_THEME_MODES,
  buildSupplierThemeMutation,
  normaliseHeroPreset,
  normaliseStoredSupplierTheme,
  normaliseThemeColor,
  normaliseThemeMode,
  resolveCategoryTheme,
  resolveSupplierTheme,
};
