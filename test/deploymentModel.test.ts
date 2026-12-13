import { describe, expect, it } from 'vitest';
import { parseDocument } from '../src/language/parser';
import { printLossless } from '../src/language/serializer';
import { serializeDeploymentModel, toDeploymentModel } from '../src/semantics/deploymentModel';
import { REPRESENTATIVE, readFixture } from './helpers';

describe('deployment model', () => {
    const model = toDeploymentModel(parseDocument(REPRESENTATIVE).document);

    it('exposes typed header fields, mappings in order and assignment order', () => {
        expect(model.mappings.map((m) => m.variable)).toEqual(['TimeMeltingSeg', 'out1', 'out2', 'Variable1', 'Variable2', 'out3', 'out4']);
        expect(model.mappings[6]?.outputPath).toBe('CombustionDashboard|Daily|Burner2GasFlowMainBurnerSP-PVUnderRange');
        expect(model.outputTime).toBe('');
        expect(model.timeRule).toBe('Periodic');
        expect(model.timeRuleConfig).toBe('Offset=86340;Day=Sun, Mon, Tue, Wed, Thu, Fri, Sat');
        expect(model.assignmentOrder).toEqual(['ST', 'END', 'TimeMeltingSeg', 'out1', 'out2', 'out3', 'out4', 'Variable1', 'Variable2']);
    });

    it('serialises the representative export losslessly from typed fields', () => {
        expect(serializeDeploymentModel(model)).toBe(REPRESENTATIVE);
        expect(serializeDeploymentModel(model, '\r\n')).toBe(REPRESENTATIVE.replace(/\n/g, '\r\n'));
    });

    it('serialises the other canonical fixtures losslessly', () => {
        for (const name of ['nested-if.piafexp', 'malformed.piafexp']) {
            const text = readFixture(name);

            expect(serializeDeploymentModel(toDeploymentModel(parseDocument(text).document))).toBe(text);
        }
    });

    it('writes edited typed fields back into the PI Builder layout', () => {
        const edited = {
            ...model,
            elements: model.elements.map((element) =>
                element.type === 'mapping' && element.variable === 'out1' ? { ...element, outputPath: 'CombustionDashboard|Daily|Renamed' } : element
            )
        };
        const reparsed = parseDocument(serializeDeploymentModel(edited));
        const section = reparsed.document.sections[0];

        expect(reparsed.diagnostics).toEqual([]);
        expect(section?.kind === 'VariableMappingSection' && section.entries[1]?.outputAttributePath).toBe('CombustionDashboard|Daily|Renamed');
    });

    it('normalises non-canonical header spacing but keeps values and the lossless printer exact', () => {
        const text = '//AnalysisOutputTime:   \n//  TimeRule:Periodic\nA := 1;';
        const document = parseDocument(text).document;

        expect(printLossless(document)).toBe(text);
        expect(serializeDeploymentModel(toDeploymentModel(document))).toBe('// AnalysisOutputTime:\n// TimeRule: Periodic\nA := 1;');
    });

    it('keeps mixed CRLF/LF line endings exactly, as real exports contain', () => {
        // Exporter header lines use CRLF; statement text keeps the LF stored in AF.
        const text = [
            '// AnalysisRuleVariableMapping:\r\n',
            '// a||Plant|A;\r\n',
            '// b||Plant|B;\r\n',
            '// AnalysisOutputTime:\r\n',
            '// TimeRule: Periodic\r\n',
            '// TimeRuleConfigString: Frequency=12\r\n',
            "a := TagVal('Unit|In');\n",
            'b := IF a > 1\n',
            'THEN 1\r\n',
            'ELSE 0;\n',
            '\n',
            'c := a + b;\r\n'
        ].join('');
        const document = parseDocument(text).document;
        const mixedModel = toDeploymentModel(document);

        expect(serializeDeploymentModel(mixedModel)).toBe(text);
        expect(serializeDeploymentModel(mixedModel, '\r\n')).toBe(text.replace(/\r?\n/g, '\r\n'));
    });

    it('keeps several mappings on one header line', () => {
        const text = '// AnalysisRuleVariableMapping:\n// a||X|Y; b||Z;\na := 1; b := 2;';

        expect(serializeDeploymentModel(toDeploymentModel(parseDocument(text).document))).toBe(text);
    });
});

