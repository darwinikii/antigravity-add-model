import type { CustomModel } from '../proxy';
/** Hint for a subagent model shown in tool schema descriptions. */
export interface SubagentModelHint {
    name: string;
    displayName?: string;
}
/** Return enabled custom models as hints for schema advertisement. */
export declare function enabledSubagentModelHints(models: CustomModel[]): SubagentModelHint[];
/** Resolve saved names first; ambiguous aliases and disabled entries never select another model. */
export declare function resolveConfiguredSubagentModel(models: CustomModel[], selector: string, aliases?: Readonly<Record<string, string>>): CustomModel | undefined;
//# sourceMappingURL=subagentModels.d.ts.map