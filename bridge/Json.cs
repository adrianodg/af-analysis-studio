using System.Collections.Generic;
using System.Web.Script.Serialization;

namespace PiAfBridge
{
    /// <summary>
    /// The wire format of the helper: every request and every response is one
    /// JSON object on one line. JavaScriptSerializer ships with .NET Framework,
    /// so the helper needs no package besides the AF SDK. It escapes the line
    /// breaks inside text values, so a response never spans two lines.
    /// </summary>
    internal static class Json
    {
        private static readonly JavaScriptSerializer Serializer = new JavaScriptSerializer
        {
            MaxJsonLength = int.MaxValue,
            RecursionLimit = 256
        };

        /// <summary>Parses one request line into its top-level fields.</summary>
        public static Dictionary<string, object> ParseRequest(string line)
        {
            Dictionary<string, object> request = Serializer.Deserialize<Dictionary<string, object>>(line);

            if (request == null)
            {
                throw new BridgeException("invalidRequest", "The request is not a JSON object.");
            }

            return request;
        }

        /// <summary>The response line for a request that succeeded.</summary>
        public static string Result(object id, object result)
        {
            return Serializer.Serialize(new Dictionary<string, object>
            {
                { "id", id },
                { "result", result }
            });
        }

        /// <summary>The response line for a request that failed.</summary>
        public static string Error(object id, string code, string message)
        {
            return Serializer.Serialize(new Dictionary<string, object>
            {
                { "id", id },
                { "error", new Dictionary<string, object> { { "code", code }, { "message", message } } }
            });
        }
    }
}
