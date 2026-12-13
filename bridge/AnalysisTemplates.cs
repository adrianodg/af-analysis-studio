using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using OSIsoft.AF;
using OSIsoft.AF.Analysis;
using OSIsoft.AF.Asset;

namespace PiAfBridge
{
    /// <summary>Reads analysis templates as AF stores them, and writes back the fields the extension edits.</summary>
    internal static class AnalysisTemplates
    {
        private const string PerformanceEquationPlugInName = "PerformanceEquation";

        /// <param name="names">Analysis template names to return, or null for all of them.</param>
        public static object Get(AFDatabase database, string elementTemplateName, List<string> names)
        {
            AFElementTemplate elementTemplate = Browse.FindElementTemplate(database, elementTemplateName);
            List<object> result = new List<object>();

            IEnumerable<AFAnalysisTemplate> templates = elementTemplate.AnalysisTemplates
                .Cast<AFAnalysisTemplate>()
                .OrderBy(template => template.Name, StringComparer.OrdinalIgnoreCase);

            foreach (AFAnalysisTemplate template in templates)
            {
                if (names != null && !names.Contains(template.Name, StringComparer.OrdinalIgnoreCase))
                {
                    continue;
                }

                result.Add(Describe(elementTemplate, template));
            }

            return result;
        }

        /// <summary>
        /// Updates existing PerformanceEquation analysis templates. Never
        /// creates or deletes anything. One failing item does not stop the others.
        /// </summary>
        /// <param name="dryRun">Write the values, then undo the check-out instead of checking in.</param>
        public static object Publish(AfSession session, AFDatabase database, List<Params> items, bool dryRun)
        {
            List<object> results = new List<object>();

            foreach (Params item in items)
            {
                string elementTemplateName = item.Required("elementTemplate");
                string name = item.Required("name");
                AFAnalysisTemplate template = null;
                string status;
                string message;

                try
                {
                    AFElementTemplate elementTemplate = Browse.FindElementTemplate(database, elementTemplateName);

                    template = elementTemplate.AnalysisTemplates[name];

                    if (template == null)
                    {
                        throw new BridgeException("notFound", "Analysis template '" + name + "' was not found on '" + elementTemplateName + "'.");
                    }

                    if (!IsPerformanceEquation(template))
                    {
                        throw new BridgeException("unsupported", "'" + name + "' is not a PerformanceEquation analysis.");
                    }

                    Apply(session, template, item);

                    if (dryRun)
                    {
                        template.UndoCheckOut(true);
                        status = "dryRun";
                        message = "Validated without checking in.";
                    }
                    else
                    {
                        template.CheckIn();
                        status = "published";
                        message = "Checked in.";
                    }
                }
                catch (Exception exception)
                {
                    status = "failed";
                    message = exception.Message;

                    if (template != null)
                    {
                        try
                        {
                            template.UndoCheckOut(true);
                        }
                        catch (Exception undoException)
                        {
                            message += " (Undoing the check-out also failed: " + undoException.Message + ")";
                        }
                    }
                }

                results.Add(new Dictionary<string, object>
                {
                    { "elementTemplate", elementTemplateName },
                    { "name", name },
                    { "status", status },
                    { "message", message }
                });
            }

            return results;
        }

        private static void Apply(AfSession session, AFAnalysisTemplate template, Params item)
        {
            string outputTime = item.RawText("outputTime");
            string timeRule = item.RawText("timeRule");
            string timeRuleConfigString = item.RawText("timeRuleConfigString");

            template.AnalysisRule.ConfigString = item.RawText("configString");
            template.AnalysisRule.VariableMapping = item.RawText("variableMapping");

            if (!string.Equals(OutputTimeText(template), outputTime, StringComparison.Ordinal))
            {
                template.OutputTime = outputTime;
            }

            string currentTimeRule = template.TimeRulePlugIn == null ? string.Empty : template.TimeRulePlugIn.Name;

            if (timeRule.Length > 0 && !string.Equals(currentTimeRule, timeRule, StringComparison.OrdinalIgnoreCase))
            {
                AFPlugIn plugIn = session.PiSystem.TimeRulePlugIns[timeRule];

                if (plugIn == null)
                {
                    throw new BridgeException("notFound", "Time rule '" + timeRule + "' is not installed on this PI System.");
                }

                template.TimeRulePlugIn = plugIn;
            }

            if (template.TimeRule != null &&
                !string.Equals(template.TimeRule.ConfigString ?? string.Empty, timeRuleConfigString, StringComparison.Ordinal))
            {
                template.TimeRule.ConfigString = timeRuleConfigString;
            }
        }

        private static Dictionary<string, object> Describe(AFElementTemplate elementTemplate, AFAnalysisTemplate template)
        {
            AFAnalysisRule rule = template.AnalysisRule;

            return new Dictionary<string, object>
            {
                { "id", template.ID.ToString() },
                { "elementTemplate", elementTemplate.Name },
                { "name", template.Name },
                { "description", template.Description ?? string.Empty },
                { "analysisRule", rule == null || rule.PlugIn == null ? string.Empty : rule.PlugIn.Name },
                { "configString", rule == null ? string.Empty : rule.ConfigString ?? string.Empty },
                { "variableMapping", rule == null ? string.Empty : rule.VariableMapping ?? string.Empty },
                { "outputTime", OutputTimeText(template) },
                { "timeRule", template.TimeRulePlugIn == null ? string.Empty : template.TimeRulePlugIn.Name },
                { "timeRuleConfigString", template.TimeRule == null ? string.Empty : template.TimeRule.ConfigString ?? string.Empty }
            };
        }

        private static string OutputTimeText(AFAnalysisTemplate template)
        {
            return Convert.ToString(template.OutputTime, CultureInfo.InvariantCulture) ?? string.Empty;
        }

        private static bool IsPerformanceEquation(AFAnalysisTemplate template)
        {
            return template.AnalysisRule != null &&
                   template.AnalysisRule.PlugIn != null &&
                   string.Equals(template.AnalysisRule.PlugIn.Name, PerformanceEquationPlugInName, StringComparison.OrdinalIgnoreCase);
        }
    }
}
