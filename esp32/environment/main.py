# Workspace twin: original aircraft and extra screen angle telemetry
try:
    from workspace_runtime import run
    run()
except Exception as error:
    print('Workspace setup failed; starting original flight:', type(error).__name__)
    import workspace_flight
    workspace_flight.run()
