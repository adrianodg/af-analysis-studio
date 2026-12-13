using System;
using System.Collections.Generic;
using OSIsoft.AF;
using OSIsoft.AF.Asset;

namespace PiAfBridge
{
    /// <summary>Read-only listing of databases, elements, element templates and attributes.</summary>
    internal static class Browse
    {
        public static object ListDatabases(AfSession session)
        {
            List<object> result = new List<object>();

            foreach (AFDatabase database in session.PiSystem.Databases)
            {
                result.Add(new Dictionary<string, object>
                {
                    { "name", database.Name },
                    { "description", database.Description ?? string.Empty }
                });
            }

            return result;
        }

        /// <param name="parentPath">Path below the database ("Root\Child"), or null for the root elements.</param>
        public static object ListElements(AFDatabase database, string parentPath)
        {
            AFElements children = parentPath == null ? database.Elements : FindElement(database, parentPath).Elements;
            List<object> result = new List<object>();

            foreach (AFElement element in children)
            {
                result.Add(new Dictionary<string, object>
                {
                    { "name", element.Name },
                    { "path", parentPath == null ? element.Name : parentPath + "\\" + element.Name },
                    { "template", element.Template == null ? string.Empty : element.Template.Name },
                    { "description", element.Description ?? string.Empty },
                    { "hasChildren", element.HasChildren }
                });
            }

            return result;
        }

        public static object ListElementTemplates(AFDatabase database)
        {
            List<object> result = new List<object>();

            foreach (AFElementTemplate template in database.ElementTemplates)
            {
                result.Add(new Dictionary<string, object>
                {
                    { "name", template.Name },
                    { "description", template.Description ?? string.Empty },
                    { "baseTemplate", template.BaseTemplate == null ? string.Empty : template.BaseTemplate.Name },
                    { "analysisTemplateCount", template.AnalysisTemplates.Count }
                });
            }

            return result;
        }

        /// <summary>
        /// Attributes of an element, or attribute templates of an element
        /// template (including those inherited from base templates).
        /// </summary>
        /// <param name="parentAttribute">"Parent|Child" path whose children are listed, or null for the top level.</param>
        public static object ListAttributes(
            AFDatabase database,
            string elementPath,
            string elementTemplate,
            string parentAttribute,
            bool recursive)
        {
            List<object> result = new List<object>();
            string[] parentSegments = parentAttribute == null
                ? new string[0]
                : parentAttribute.Split(new[] { '|' }, StringSplitOptions.RemoveEmptyEntries);

            if (elementTemplate != null)
            {
                IEnumerable<AFAttributeTemplate> templates = TopLevelAttributeTemplates(FindElementTemplate(database, elementTemplate));

                foreach (string segment in parentSegments)
                {
                    AFAttributeTemplate parent = null;

                    foreach (AFAttributeTemplate candidate in templates)
                    {
                        if (string.Equals(candidate.Name, segment, StringComparison.OrdinalIgnoreCase))
                        {
                            parent = candidate;
                            break;
                        }
                    }

                    if (parent == null)
                    {
                        throw new BridgeException("notFound", "Attribute template '" + parentAttribute + "' was not found.");
                    }

                    List<AFAttributeTemplate> next = new List<AFAttributeTemplate>();

                    foreach (AFAttributeTemplate child in parent.AttributeTemplates)
                    {
                        next.Add(child);
                    }

                    templates = next;
                }

                foreach (AFAttributeTemplate template in templates)
                {
                    AddAttributeTemplate(result, template, parentAttribute, recursive);
                }

                return result;
            }

            if (elementPath == null)
            {
                throw new BridgeException("invalidParams", "listAttributes needs 'elementPath' or 'elementTemplate'.");
            }

            AFAttributes attributes = FindElement(database, elementPath).Attributes;

            foreach (string segment in parentSegments)
            {
                AFAttribute parent = attributes[segment];

                if (parent == null)
                {
                    throw new BridgeException("notFound", "Attribute '" + parentAttribute + "' was not found.");
                }

                attributes = parent.Attributes;
            }

            foreach (AFAttribute attribute in attributes)
            {
                AddAttribute(result, attribute, parentAttribute, recursive);
            }

            return result;
        }

        public static AFElementTemplate FindElementTemplate(AFDatabase database, string name)
        {
            AFElementTemplate template = database.ElementTemplates[name];

            if (template == null)
            {
                throw new BridgeException("notFound", "Element template '" + name + "' was not found.");
            }

            return template;
        }

        private static AFElement FindElement(AFDatabase database, string path)
        {
            AFElements children = database.Elements;
            AFElement element = null;

            foreach (string segment in path.Split(new[] { '\\' }, StringSplitOptions.RemoveEmptyEntries))
            {
                element = children[segment];

                if (element == null)
                {
                    throw new BridgeException("notFound", "Element '" + path + "' was not found.");
                }

                children = element.Elements;
            }

            if (element == null)
            {
                throw new BridgeException("invalidParams", "The element path is empty.");
            }

            return element;
        }

        /// <summary>Top-level attribute templates of a template and its base templates; a derived one wins by name.</summary>
        private static List<AFAttributeTemplate> TopLevelAttributeTemplates(AFElementTemplate template)
        {
            List<AFElementTemplate> chain = new List<AFElementTemplate>();

            for (AFElementTemplate current = template; current != null && !chain.Contains(current); current = current.BaseTemplate)
            {
                chain.Insert(0, current);
            }

            List<AFAttributeTemplate> result = new List<AFAttributeTemplate>();

            foreach (AFElementTemplate level in chain)
            {
                foreach (AFAttributeTemplate attribute in level.AttributeTemplates)
                {
                    result.RemoveAll(existing => string.Equals(existing.Name, attribute.Name, StringComparison.OrdinalIgnoreCase));
                    result.Add(attribute);
                }
            }

            return result;
        }

        private static void AddAttributeTemplate(List<object> result, AFAttributeTemplate template, string parentPath, bool recursive)
        {
            string path = parentPath == null ? template.Name : parentPath + "|" + template.Name;

            result.Add(new Dictionary<string, object>
            {
                { "name", template.Name },
                { "path", path },
                { "description", template.Description ?? string.Empty },
                { "type", template.Type == null ? string.Empty : template.Type.Name },
                { "uom", template.DefaultUOM == null ? string.Empty : template.DefaultUOM.Abbreviation },
                { "dataReference", template.DataReferencePlugIn == null ? string.Empty : template.DataReferencePlugIn.Name },
                { "configString", template.ConfigString ?? string.Empty },
                { "hasChildren", template.AttributeTemplates.Count > 0 },
                { "template", template.ElementTemplate == null ? string.Empty : template.ElementTemplate.Name },
                { "categories", CategoryNames(template.Categories) }
            });

            if (recursive)
            {
                foreach (AFAttributeTemplate child in template.AttributeTemplates)
                {
                    AddAttributeTemplate(result, child, path, true);
                }
            }
        }

        /// <summary>Names of the attribute categories, in AF's order. The extension does the grouping.</summary>
        private static List<string> CategoryNames(AFCategories categories)
        {
            List<string> names = new List<string>();

            if (categories != null)
            {
                foreach (AFCategory category in categories)
                {
                    names.Add(category.Name);
                }
            }

            return names;
        }

        /// <summary>Name of the element template that defines the attribute's template, or empty.</summary>
        private static string TemplateOrigin(AFAttribute attribute)
        {
            AFAttributeTemplate template = attribute.Template;

            return template == null || template.ElementTemplate == null ? string.Empty : template.ElementTemplate.Name;
        }

        private static void AddAttribute(List<object> result, AFAttribute attribute, string parentPath, bool recursive)
        {
            string path = parentPath == null ? attribute.Name : parentPath + "|" + attribute.Name;

            result.Add(new Dictionary<string, object>
            {
                { "name", attribute.Name },
                { "path", path },
                { "description", attribute.Description ?? string.Empty },
                { "type", attribute.Type == null ? string.Empty : attribute.Type.Name },
                { "uom", attribute.DefaultUOM == null ? string.Empty : attribute.DefaultUOM.Abbreviation },
                { "dataReference", attribute.DataReferencePlugIn == null ? string.Empty : attribute.DataReferencePlugIn.Name },
                { "configString", attribute.ConfigString ?? string.Empty },
                { "hasChildren", attribute.Attributes.Count > 0 },
                { "template", TemplateOrigin(attribute) },
                { "categories", CategoryNames(attribute.Categories) }
            });

            if (recursive)
            {
                foreach (AFAttribute child in attribute.Attributes)
                {
                    AddAttribute(result, child, path, true);
                }
            }
        }
    }
}
