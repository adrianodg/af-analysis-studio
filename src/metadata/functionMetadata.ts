/**
 * Typed semantic metadata for PI AF functions: argument roles and data
 * access semantics. This table is authoritative for semantics; the scraped
 * JSON documentation is only used for hover text and as a fallback source of
 * parameter names.
 */

export type ArgumentRole =
    /** A single-quoted attribute reference (`attname`). */
    | 'attribute'
    /** A PI time expression (`starttime`, `endtime`, `t1`). */
    | 'time'
    /** A PI time interval (`timestep`). */
    | 'interval'
    /** A predicate over `$val`, as in `FilterData(a1, $val > 0)`. */
    | 'condition'
    /** Any other value. */
    | 'value';

export type AccessKind =
    /** Current value of the input at evaluation time. */
    | 'current'
    /** Value at a specific timestamp. */
    | 'pointInTime'
    /** Duration or search over a time range (`TimeGT`, `FindEq`). */
    | 'timeRange'
    /** Statistical summary over a time range (`TagAvg`, `TagMax`). */
    | 'summary'
    /** Previous archived event (`PrevVal`, `PrevEvent`). */
    | 'previousEvent'
    /** Next archived event (`NextVal`, `NextEvent`). */
    | 'nextEvent'
    /** Archived event lists (`RecordedValues`). */
    | 'recordedValues'
    /** Interpolated samples (`InterpolatedValues`). */
    | 'interpolatedValues'
    /** Attribute or point configuration, not data (`TagEU`, `TagDesc`). */
    | 'configuration'
    /** No attribute data access. */
    | 'none';

export interface FunctionSemantics {
    readonly name: string;
    readonly roles: readonly ArgumentRole[];
    /** Role for arguments beyond `roles.length` (variadic functions). */
    readonly restRole?: ArgumentRole;
    readonly access: AccessKind;
    readonly minArguments?: number;
    readonly maxArguments?: number;
    /** A second documented signature with fewer arguments, whose arguments have other roles. */
    readonly shortForm?: {
        readonly roles: readonly ArgumentRole[];
        /** Argument counts that select this form. */
        readonly minArguments: number;
        readonly maxArguments: number;
    };
}

/** Access kinds that read archived history rather than the current value. */
export function isHistoricalAccess(access: AccessKind): boolean {
    return access === 'pointInTime'
        || access === 'timeRange'
        || access === 'summary'
        || access === 'previousEvent'
        || access === 'nextEvent'
        || access === 'recordedValues'
        || access === 'interpolatedValues';
}

const RANGE_SUMMARY: readonly ArgumentRole[] = ['attribute', 'time', 'time'];
const TIME_RANGE_COMPARE: readonly ArgumentRole[] = ['attribute', 'time', 'time', 'value'];

function define(name: string, roles: readonly ArgumentRole[], access: AccessKind, extra: Partial<FunctionSemantics> = {}): FunctionSemantics {
    return { name, roles, access, ...extra };
}

const TABLE: readonly FunctionSemantics[] = [
    // Duration and search over a time range.
    ...['TimeEq', 'TimeGE', 'TimeGT', 'TimeLE', 'TimeLT', 'TimeNE'].map((name) => define(name, TIME_RANGE_COMPARE, 'timeRange', { minArguments: 4, maxArguments: 4 })),
    ...['FindEq', 'FindGE', 'FindGT', 'FindLE', 'FindLT', 'FindNE'].map((name) => define(name, TIME_RANGE_COMPARE, 'timeRange', { minArguments: 4, maxArguments: 4 })),

    // Summaries over a time range.
    ...['TagAvg', 'TagMax', 'TagMin', 'TagMean', 'TagTot', 'StDev', 'Range', 'PctGood', 'EventCount'].map((name) =>
        define(name, RANGE_SUMMARY, 'summary', { restRole: 'value', minArguments: 3 })
    ),
    define('NumOfChanges', RANGE_SUMMARY, 'summary', { minArguments: 3, maxArguments: 3 }),
    define('Cov', ['attribute', 'attribute', 'value', 'time', 'time', 'value'], 'summary', { restRole: 'value', minArguments: 6 }),
    // LinRegr(x, y, mode, starttime, endtime [, pctgood]) or LinRegr(y, starttime, endtime [, pctgood]).
    define('LinRegr', ['attribute', 'attribute', 'value', 'time', 'time'], 'summary', {
        restRole: 'value',
        minArguments: 3,
        shortForm: { roles: ['attribute', 'time', 'time', 'value'], minArguments: 3, maxArguments: 4 }
    }),

    // Archived values.
    define('RecordedValues', RANGE_SUMMARY, 'recordedValues', { restRole: 'value', minArguments: 3 }),
    define('RecordedValuesByCount', ['attribute', 'time', 'value'], 'recordedValues', { restRole: 'value', minArguments: 3 }),
    define('InterpolatedValues', ['attribute', 'time', 'time', 'interval'], 'interpolatedValues', { minArguments: 4, maxArguments: 4 }),

    // Neighbouring events and point-in-time values.
    define('PrevVal', ['attribute', 'time'], 'previousEvent', { minArguments: 2, maxArguments: 2 }),
    define('PrevEvent', ['attribute', 'time'], 'previousEvent', { minArguments: 2, maxArguments: 2 }),
    define('NextVal', ['attribute', 'time'], 'nextEvent', { minArguments: 2, maxArguments: 2 }),
    define('NextEvent', ['attribute', 'time'], 'nextEvent', { minArguments: 2, maxArguments: 2 }),
    define('TagVal', ['attribute', 'time'], 'pointInTime', { minArguments: 1, maxArguments: 2 }),
    define('TagBad', ['attribute', 'time'], 'pointInTime', { minArguments: 1, maxArguments: 2 }),
    define('HasChanged', ['attribute', 'time'], 'pointInTime', { minArguments: 2, maxArguments: 2 }),
    define('SecSinceChange', ['attribute'], 'current', { minArguments: 1, maxArguments: 1 }),

    // Configuration lookups.
    ...['TagDesc', 'TagEU', 'TagExDesc', 'TagName', 'TagSource', 'TagSpan', 'TagTypVal', 'TagType', 'TagZero'].map((name) =>
        define(name, ['attribute'], 'configuration', { minArguments: 1, maxArguments: 1 })
    ),
    define('IsSet', ['attribute', 'value'], 'configuration', { minArguments: 2, maxArguments: 2 }),
    define('DigState', ['value', 'attribute'], 'configuration', { minArguments: 1, maxArguments: 2 }),

    // Time arithmetic on a time argument.
    ...['Bod', 'Bom', 'Bonm', 'Day', 'DaySec', 'Hour', 'Minute', 'Month', 'Noon', 'Second', 'Weekday', 'Year', 'Yearday'].map((name) =>
        define(name, ['time'], 'none', { minArguments: 1, maxArguments: 1 })
    ),

    // Array helpers with a $val predicate.
    define('FilterData', ['value', 'condition'], 'none', { minArguments: 2, maxArguments: 2 }),
    define('MapData', ['value', 'condition'], 'none', { minArguments: 2, maxArguments: 2 }),
    define('FirstValue', ['value', 'condition'], 'none', { minArguments: 1, maxArguments: 2 }),
    define('LastValue', ['value', 'condition'], 'none', { minArguments: 1, maxArguments: 2 }),

    // Control functions with distinct semantics:
    // Exit() stops evaluation immediately; NoOutput() suppresses the current
    // result while the remaining expressions continue to evaluate.
    define('Exit', [], 'none', { minArguments: 0, maxArguments: 0 }),
    define('NoOutput', [], 'none', { minArguments: 0, maxArguments: 0 })
];

const BY_NAME: ReadonlyMap<string, FunctionSemantics> = new Map(TABLE.map((entry) => [entry.name.toLowerCase(), entry]));

export function lookupFunctionSemantics(name: string): FunctionSemantics | undefined {
    return BY_NAME.get(name.toLowerCase());
}

/**
 * Derives roles from a documented syntax string such as
 * `TimeGT(attname, starttime, endtime, x)`. Used for functions without an
 * explicit table entry.
 */
export function rolesFromSyntax(syntax: string): ArgumentRole[] {
    const open = syntax.indexOf('(');
    const close = syntax.lastIndexOf(')');

    if (open === -1 || close <= open) {
        return [];
    }

    return syntax
        .slice(open + 1, close)
        .replace(/[[\]]/g, '')
        .split(',')
        .map((part) => part.trim().toLowerCase())
        .filter((part) => part !== '' && !part.startsWith('...') && !part.startsWith('…'))
        .map((part): ArgumentRole => {
            if (part.startsWith('attname')) {
                return 'attribute';
            }

            if (part === 'starttime' || part === 'endtime' || /^t\d*$/.test(part)) {
                return 'time';
            }

            if (part === 'timestep') {
                return 'interval';
            }

            if (part.startsWith('condition') || part.startsWith('function(')) {
                return 'condition';
            }

            return 'value';
        });
}

/** `argumentCount` picks between signatures; leave it out while the call is still being typed. */
export function roleForArgument(
    semantics: FunctionSemantics | undefined,
    fallbackRoles: readonly ArgumentRole[],
    index: number,
    argumentCount?: number
): ArgumentRole {
    if (semantics) {
        const { shortForm } = semantics;

        if (shortForm && argumentCount !== undefined && argumentCount >= shortForm.minArguments && argumentCount <= shortForm.maxArguments) {
            return shortForm.roles[index] ?? 'value';
        }

        return semantics.roles[index] ?? semantics.restRole ?? 'value';
    }

    return fallbackRoles[index] ?? 'value';
}
