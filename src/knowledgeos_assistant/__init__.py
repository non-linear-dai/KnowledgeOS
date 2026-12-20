"""Optional assistant gateway for KnowledgeOS authoring.

Authoring calls use the requesting user's own credential. Extraction previews
verify the responsible user and run the external host with a separate Agent
credential over MCP. Web routes never submit changes.
"""

__version__ = "1.0.0"
