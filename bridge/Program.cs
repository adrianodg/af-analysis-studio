using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using OSIsoft.AF;

namespace PiAfBridge
{
    /// <summary>
    /// PI AF helper for AF Analysis Studio, a VS Code extension.
    ///
    /// Reads one JSON request per line from stdin and writes one JSON response
    /// per line to stdout:
    ///     {"id": 1, "method": "listDatabases", "params": {}}
    ///     {"id": 1, "result": [...]}   or   {"id": 1, "error": {"code": "...", "message": "..."}}
    ///
    /// The schema is defined by src/af/protocol.ts in the extension. This
    /// program only reads and writes AF objects and returns raw field values;
    /// formatting, GUID stripping and comparison are done by the extension.
    /// </summary>
    internal static class Program
    {
        private const int ProtocolVersion = 1;

        private static int Main()
        {
            // stdout carries protocol lines only. Anything a library prints
            // through Console.Out is redirected to stderr, which is log text.
            Stream standardOutput = Console.OpenStandardOutput();
            Console.SetOut(Console.Error);

            UTF8Encoding utf8 = new UTF8Encoding(false);
            StreamReader reader = new StreamReader(Console.OpenStandardInput(), utf8);
            StreamWriter writer = new StreamWriter(standardOutput, utf8) { AutoFlush = true, NewLine = "\n" };
            AfSession session = new AfSession();

            string line;

            while ((line = reader.ReadLine()) != null)
            {
                if (line.Trim().Length == 0)
                {
                    continue;
                }

                object id = null;
                string response;

                try
                {
                    Dictionary<string, object> request = Json.ParseRequest(line);

                    request.TryGetValue("id", out id);

                    object method;
                    object parameters;

                    request.TryGetValue("method", out method);
                    request.TryGetValue("params", out parameters);

                    response = Json.Result(id, Dispatch(session, Convert.ToString(method), new Params(parameters as Dictionary<string, object>)));
                }
                catch (BridgeException exception)
                {
                    response = Json.Error(id, exception.Code, exception.Message);
                }
                catch (Exception exception)
                {
                    Console.Error.WriteLine(exception.ToString());
                    response = Json.Error(id, "afError", exception.Message);
                }

                writer.WriteLine(response);
            }

            return 0;
        }

        private static object Dispatch(AfSession session, string method, Params parameters)
        {
            switch (method)
            {
                case "hello":
                    return new Dictionary<string, object>
                    {
                        { "bridgeVersion", typeof(Program).Assembly.GetName().Version.ToString() },
                        { "protocolVersion", ProtocolVersion },
                        { "afSdkVersion", typeof(PISystem).Assembly.GetName().Version.ToString() }
                    };
                case "listSystems":
                    return session.ListSystems();
                case "connect":
                    return session.Connect(parameters.Text("system"));
                case "listDatabases":
                    return Browse.ListDatabases(session);
                case "listElements":
                    return Browse.ListElements(session.Database(parameters.Required("database")), parameters.Text("parentPath"));
                case "listAttributes":
                    return Browse.ListAttributes(
                        session.Database(parameters.Required("database")),
                        parameters.Text("elementPath"),
                        parameters.Text("elementTemplate"),
                        parameters.Text("parentAttribute"),
                        parameters.Flag("recursive"));
                case "listElementTemplates":
                    return Browse.ListElementTemplates(session.Database(parameters.Required("database")));
                case "getAnalysisTemplates":
                    return AnalysisTemplates.Get(
                        session.Database(parameters.Required("database")),
                        parameters.Required("elementTemplate"),
                        parameters.TextList("names"));
                case "publishAnalysisTemplates":
                    return AnalysisTemplates.Publish(
                        session,
                        session.Database(parameters.Required("database")),
                        parameters.ObjectList("items"),
                        parameters.Flag("dryRun"));
                default:
                    throw new BridgeException("unknownMethod", "Unknown method '" + method + "'.");
            }
        }
    }

    /// <summary>An error with a code the extension can act on.</summary>
    internal sealed class BridgeException : Exception
    {
        public BridgeException(string code, string message) : base(message)
        {
            Code = code;
        }

        public string Code { get; }
    }
}
