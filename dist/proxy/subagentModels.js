"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.enabledSubagentModelHints = enabledSubagentModelHints;
exports.resolveConfiguredSubagentModel = resolveConfiguredSubagentModel;
const modelCatalog_1 = require("./modelCatalog");
const lastSegment = (value) => value.slice(value.lastIndexOf('/') + 1);
const normSlug = (value) => value
    .replace(/^models\//i, '')
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
const stripCustom = (value) => value.replace(/^custom-/, '');
/** Return enabled custom models as hints for schema advertisement. */
function enabledSubagentModelHints(models) {
    return models
        .filter((model) => model.enabled !== false)
        .map((model) => ({ name: model.name, displayName: (0, modelCatalog_1.fallbackModelDisplayName)(model) }));
}
/** Resolve saved names first; ambiguous aliases and disabled entries never select another model. */
function resolveConfiguredSubagentModel(models, selector, aliases = {}) {
    // `@` names are reserved for modelAliases in addon settings (#113); an unknown one selects nothing.
    if (selector.startsWith('@')) {
        const target = Object.prototype.hasOwnProperty.call(aliases, selector) ? aliases[selector] : undefined;
        return target && !target.startsWith('@') ? resolveConfiguredSubagentModel(models, target) : undefined;
    }
    const exact = models.find((model) => model.name === selector);
    if (exact)
        return exact.enabled !== false ? exact : undefined;
    const alias = selector.replace(/^models\//, '');
    // A looser tier is only consulted when every stricter tier found nothing, so a
    // fuzzy match can never make an alias that used to be unique ambiguous.
    const tiers = [
        // Tier 1: catalog/local slug exact match
        (model) => (0, modelCatalog_1.catalogModelSlug)(model, models) === alias || (0, modelCatalog_1.localModelSlug)(model) === alias,
        // Tier 2: name with models/ prefix, displayName, externalModelName, fallbackModelDisplayName exact match
        (model) => model.name === `models/${alias}` ||
            [model.displayName, model.externalModelName, (0, modelCatalog_1.fallbackModelDisplayName)(model)].some((name) => name === selector || name === alias),
        // Tier 3: last segment match on name or externalModelName
        (model) => [model.name, model.externalModelName].some((name) => typeof name === 'string' && lastSegment(name) === lastSegment(alias)),
    ];
    for (const tier of tiers) {
        const matches = models.filter(tier);
        if (matches.length)
            return matches.length === 1 && matches[0].enabled !== false ? matches[0] : undefined;
    }
    // Tier 4: case-insensitive exact match on multiple fields
    const trimmed = selector.trim();
    const lowerSelector = trimmed.toLowerCase();
    const lowerAlias = lowerSelector.replace(/^models\//, '');
    const tier4 = (model) => {
        const candidates = [
            model.name,
            (0, modelCatalog_1.catalogModelSlug)(model, models),
            (0, modelCatalog_1.localModelSlug)(model),
            model.displayName,
            model.externalModelName,
            (0, modelCatalog_1.fallbackModelDisplayName)(model),
        ];
        for (const candidate of candidates) {
            if (typeof candidate !== 'string')
                continue;
            const lowerCandidate = candidate.toLowerCase();
            if (lowerCandidate === lowerSelector || lowerCandidate === lowerAlias)
                return true;
            if (model.name.toLowerCase() === `models/${lowerAlias}`)
                return true;
            if (lastSegment(model.name.toLowerCase()) === lastSegment(lowerAlias))
                return true;
            if (typeof model.externalModelName === 'string' && lastSegment(model.externalModelName.toLowerCase()) === lastSegment(lowerAlias))
                return true;
        }
        return false;
    };
    const tier4Matches = models.filter(tier4);
    if (tier4Matches.length)
        return tier4Matches.length === 1 && tier4Matches[0].enabled !== false ? tier4Matches[0] : undefined;
    // Tier 5: slug-normalized match
    const normTarget = normSlug(trimmed);
    const normCore = stripCustom(normTarget);
    if (normCore.length > 0) {
        const tier5 = (model) => {
            const candidates = [
                model.name,
                model.externalModelName,
                model.displayName,
                (0, modelCatalog_1.fallbackModelDisplayName)(model),
                (0, modelCatalog_1.catalogModelSlug)(model, models),
                typeof model.name === 'string' ? lastSegment(model.name) : undefined,
                typeof model.externalModelName === 'string' ? lastSegment(model.externalModelName) : undefined,
            ];
            for (const candidate of candidates) {
                if (typeof candidate !== 'string')
                    continue;
                const c = normSlug(candidate);
                if (c === normTarget || stripCustom(c) === normCore)
                    return true;
            }
            return false;
        };
        const tier5Matches = models.filter(tier5);
        if (tier5Matches.length)
            return tier5Matches.length === 1 && tier5Matches[0].enabled !== false ? tier5Matches[0] : undefined;
    }
    return undefined;
}
//# sourceMappingURL=subagentModels.js.map