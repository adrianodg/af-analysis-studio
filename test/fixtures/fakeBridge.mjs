// Stand-in for the C# AF helper (bridge/). Speaks the protocol of
// src/af/protocol.ts from an in-memory AF model read from a JSON file:
//
//   node fakeBridge.mjs <model.json>
//
// Methods whose names start with "__" exist only to exercise failure handling.
import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const model = JSON.parse(readFileSync(process.argv[2], 'utf8'));
let connectedSystem = null;

class AfError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

function database(name) {
    if (connectedSystem === null) {
        throw new AfError('notConnected', 'Not connected to a PI System.');
    }

    const key = Object.keys(model.databases).find((candidate) => same(candidate, name));

    if (key === undefined) {
        throw new AfError('notFound', `AF database '${name}' was not found.`);
    }

    return model.databases[key];
}

function elementAt(db, path) {
    let children = db.elements ?? [];
    let element;

    for (const segment of path.split('\\').filter((part) => part !== '')) {
        element = children.find((candidate) => same(candidate.name, segment));

        if (!element) {
            throw new AfError('notFound', `Element '${path}' was not found.`);
        }

        children = element.elements ?? [];
    }

    return element;
}

function elementTemplate(db, name) {
    const template = (db.elementTemplates ?? []).find((candidate) => same(candidate.name, name));

    if (!template) {
        throw new AfError('notFound', `Element template '${name}' was not found.`);
    }

    return template;
}

/**
 * Attribute templates of a template and its base templates; a derived one wins
 * by name. Each carries `definedBy`, the template it comes from.
 */
function templateAttributes(db, template) {
    const own = (template.attributes ?? []).map((attribute) => ({ ...attribute, definedBy: template.name }));
    const inherited = template.baseTemplate ? templateAttributes(db, elementTemplate(db, template.baseTemplate)) : [];

    return [...inherited.filter((attribute) => !own.some((candidate) => same(candidate.name, attribute.name))), ...own];
}

/** `definedBy` is the defining template of the enclosing top-level attribute; child attributes share it. */
function attributeInfos(attributes, prefix, recursive, definedBy = '') {
    return attributes.flatMap((attribute) => {
        const path = prefix === '' ? attribute.name : `${prefix}|${attribute.name}`;
        const children = attribute.attributes ?? [];
        const template = attribute.definedBy ?? definedBy;
        const info = {
            name: attribute.name,
            path,
            description: attribute.description ?? '',
            type: attribute.type ?? 'Double',
            uom: attribute.uom ?? null,
            dataReference: attribute.dataReference ?? '',
            configString: attribute.configString ?? '',
            hasChildren: children.length > 0,
            template,
            categories: attribute.categories ?? []
        };

        return recursive ? [info, ...attributeInfos(children, path, true, template)] : [info];
    });
}

function analysisTemplateInfo(template, analysis) {
    return {
        id: analysis.id,
        elementTemplate: template.name,
        name: analysis.name,
        description: analysis.description ?? '',
        analysisRule: analysis.analysisRule,
        configString: analysis.configString,
        variableMapping: analysis.variableMapping,
        outputTime: analysis.outputTime ?? '',
        timeRule: analysis.timeRule ?? '',
        timeRuleConfigString: analysis.timeRuleConfigString ?? ''
    };
}

const methods = {
    hello: () => ({ bridgeVersion: 'fake', protocolVersion: model.protocolVersion ?? 1, afSdkVersion: '0.0.0.0' }),

    listSystems: () => model.systems,

    connect: ({ system }) => {
        const target = system === undefined ? model.systems.find((candidate) => candidate.isDefault) : model.systems.find((candidate) => same(candidate.name, system));

        if (!target) {
            throw new AfError('notFound', system === undefined ? 'No default PI System is configured on this machine.' : `PI System '${system}' was not found.`);
        }

        connectedSystem = target.name;

        return { system: target.name, user: model.user };
    },

    listDatabases: () => {
        if (connectedSystem === null) {
            throw new AfError('notConnected', 'Not connected to a PI System.');
        }

        return Object.entries(model.databases).map(([name, db]) => ({ name, description: db.description ?? '' }));
    },

    listElements: ({ database: name, parentPath }) => {
        const db = database(name);
        const parent = parentPath ? elementAt(db, parentPath) : undefined;
        const children = parent ? (parent.elements ?? []) : (db.elements ?? []);

        return children.map((element) => ({
            name: element.name,
            path: parentPath ? `${parentPath}\\${element.name}` : element.name,
            template: element.template ?? '',
            description: element.description ?? '',
            hasChildren: (element.elements ?? []).length > 0
        }));
    },

    listAttributes: ({ database: name, elementPath, elementTemplate: templateName, parentAttribute, recursive }) => {
        const db = database(name);
        let attributes;

        if (templateName !== undefined) {
            attributes = templateAttributes(db, elementTemplate(db, templateName));
        } else {
            const element = elementAt(db, elementPath ?? '');

            if (!element) {
                throw new AfError('invalidParams', 'listAttributes needs elementPath or elementTemplate.');
            }

            attributes = element.attributes ?? (element.template ? templateAttributes(db, elementTemplate(db, element.template)) : []);
        }

        let definedBy = '';

        for (const segment of (parentAttribute ?? '').split('|').filter((part) => part !== '')) {
            const parent = attributes.find((candidate) => same(candidate.name, segment));

            if (!parent) {
                throw new AfError('notFound', `Attribute '${parentAttribute}' was not found.`);
            }

            definedBy = parent.definedBy ?? definedBy;
            attributes = parent.attributes ?? [];
        }

        return attributeInfos(attributes, parentAttribute ?? '', recursive === true, definedBy);
    },

    listElementTemplates: ({ database: name }) =>
        (database(name).elementTemplates ?? []).map((template) => ({
            name: template.name,
            description: template.description ?? '',
            baseTemplate: template.baseTemplate ?? '',
            analysisTemplateCount: (template.analysisTemplates ?? []).length
        })),

    getAnalysisTemplates: ({ database: name, elementTemplate: templateName, names }) => {
        const template = elementTemplate(database(name), templateName);

        return (template.analysisTemplates ?? [])
            .filter((analysis) => names === undefined || names.some((wanted) => same(wanted, analysis.name)))
            .map((analysis) => analysisTemplateInfo(template, analysis));
    },

    publishAnalysisTemplates: ({ database: name, dryRun, items }) => {
        const db = database(name);

        return items.map((item) => {
            const result = (status, message) => ({ elementTemplate: item.elementTemplate, name: item.name, status, message });
            const template = (db.elementTemplates ?? []).find((candidate) => same(candidate.name, item.elementTemplate));
            const analysis = template?.analysisTemplates?.find((candidate) => same(candidate.name, item.name));

            // `crashPublish` ends the helper on reaching this item. Items before it stay checked in, as on a real server.
            if (!dryRun && (model.crashPublish ?? []).some((crashing) => same(crashing, item.name))) {
                writeFileSync(process.argv[2], JSON.stringify(model));
                process.exit(3);
            }

            if (!analysis) {
                return result('failed', `Analysis template '${item.name}' was not found on '${item.elementTemplate}'.`);
            }

            if ((model.failPublish ?? []).some((failing) => same(failing, item.name))) {
                return result('failed', 'The AF server rejected the change.');
            }

            if (dryRun) {
                return result('dryRun', 'Validated without checking in.');
            }

            // `manglePublish` simulates a server that stores something else than it was sent.
            analysis.configString = (model.manglePublish ?? []).some((mangled) => same(mangled, item.name)) ? `${item.configString}\nextra := 1;` : item.configString;
            analysis.variableMapping = item.variableMapping;
            analysis.outputTime = item.outputTime;
            analysis.timeRule = item.timeRule;
            analysis.timeRuleConfigString = item.timeRuleConfigString;
            (model.publishLog ??= []).push(item.name);

            return result('published', 'Checked in.');
        });
    },

    __publishLog: () => model.publishLog ?? [],
    __crash: () => process.exit(3),
    __hang: () => new Promise(() => undefined),
    __garbage: () => {
        process.stdout.write('AF SDK banner text that is not JSON\n{"id": "not-a-number"}\n');

        return 'after garbage';
    },
    __stderr: () => {
        process.stderr.write('warning from the helper\n');

        return 'logged';
    },
    __raw: ({ method }) => model.rawResults?.[method]
};

const input = createInterface({ input: process.stdin });

input.on('line', async (line) => {
    let id = null;

    try {
        const request = JSON.parse(line);

        id = request.id;

        const handler = methods[request.method];

        if (!handler) {
            throw new AfError('unknownMethod', `Unknown method '${request.method}'.`);
        }

        const overridden = model.rawResults?.[request.method];
        const result = overridden !== undefined && request.method !== '__raw' ? overridden : await handler(request.params ?? {});

        process.stdout.write(`${JSON.stringify({ id, result })}\n`);
    } catch (error) {
        process.stdout.write(`${JSON.stringify({ id, error: { code: error.code ?? 'error', message: error.message } })}\n`);
    }
});
