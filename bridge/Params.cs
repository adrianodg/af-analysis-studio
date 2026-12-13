using System;
using System.Collections;
using System.Collections.Generic;

namespace PiAfBridge
{
    /// <summary>Typed access to the "params" object of a request.</summary>
    internal sealed class Params
    {
        private readonly Dictionary<string, object> values;

        public Params(Dictionary<string, object> values)
        {
            this.values = values ?? new Dictionary<string, object>();
        }

        /// <summary>The text value, or null when it is missing or empty.</summary>
        public string Text(string name)
        {
            object value;

            if (!values.TryGetValue(name, out value) || value == null)
            {
                return null;
            }

            string text = Convert.ToString(value);

            return text.Length == 0 ? null : text;
        }

        /// <summary>The text value exactly as sent; empty when missing.</summary>
        public string RawText(string name)
        {
            object value;

            return values.TryGetValue(name, out value) && value != null ? Convert.ToString(value) : string.Empty;
        }

        public string Required(string name)
        {
            string text = Text(name);

            if (text == null)
            {
                throw new BridgeException("invalidParams", "Parameter '" + name + "' is required.");
            }

            return text;
        }

        public bool Flag(string name)
        {
            object value;

            return values.TryGetValue(name, out value) && value is bool && (bool)value;
        }

        /// <summary>The list of text values, or null when the parameter is missing.</summary>
        public List<string> TextList(string name)
        {
            object value;

            if (!values.TryGetValue(name, out value) || !(value is IEnumerable) || value is string)
            {
                return null;
            }

            List<string> result = new List<string>();

            foreach (object item in (IEnumerable)value)
            {
                result.Add(Convert.ToString(item));
            }

            return result;
        }

        public List<Params> ObjectList(string name)
        {
            List<Params> result = new List<Params>();
            object value;

            if (!values.TryGetValue(name, out value) || !(value is IEnumerable) || value is string)
            {
                return result;
            }

            foreach (object item in (IEnumerable)value)
            {
                result.Add(new Params(item as Dictionary<string, object>));
            }

            return result;
        }
    }
}
