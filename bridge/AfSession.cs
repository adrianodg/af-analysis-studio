using System.Collections.Generic;
using OSIsoft.AF;

namespace PiAfBridge
{
    /// <summary>The PI System this process is connected to. Uses Windows integrated security only.</summary>
    internal sealed class AfSession
    {
        private PISystem system;

        public PISystem PiSystem
        {
            get
            {
                if (system == null)
                {
                    throw new BridgeException("notConnected", "Not connected to a PI System.");
                }

                return system;
            }
        }

        public object ListSystems()
        {
            PISystems systems = new PISystems();
            PISystem defaultSystem = systems.DefaultPISystem;
            List<object> result = new List<object>();

            foreach (PISystem candidate in systems)
            {
                result.Add(new Dictionary<string, object>
                {
                    { "name", candidate.Name },
                    { "isDefault", defaultSystem != null && candidate.ID == defaultSystem.ID }
                });
            }

            return result;
        }

        public object Connect(string name)
        {
            PISystems systems = new PISystems();
            PISystem target = name == null ? systems.DefaultPISystem : systems[name];

            if (target == null)
            {
                throw new BridgeException(
                    "notFound",
                    name == null
                        ? "No default PI System is configured on this machine."
                        : "PI System '" + name + "' was not found.");
            }

            target.Connect();
            system = target;

            return new Dictionary<string, object>
            {
                { "system", target.Name },
                { "user", target.CurrentUserName ?? string.Empty }
            };
        }

        /// <summary>The named AF database, brought up to date with the server.</summary>
        public AFDatabase Database(string name)
        {
            AFDatabase database = PiSystem.Databases[name];

            if (database == null)
            {
                throw new BridgeException("notFound", "AF database '" + name + "' was not found in PI System '" + PiSystem.Name + "'.");
            }

            // AF SDK caches what it has loaded. Without this, a change made in PI
            // System Explorer after this process started would stay invisible to
            // Refresh, Compare and the conflict check of Publish.
            database.Refresh();

            return database;
        }
    }
}
