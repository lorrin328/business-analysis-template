from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
DEPLOY_SCRIPT = (ROOT / "deploy" / "deploy.sh").read_text(encoding="utf-8")


def _position(fragment: str) -> int:
    position = DEPLOY_SCRIPT.find(fragment)
    assert position >= 0, f"missing deploy fragment: {fragment}"
    return position


def test_online_backup_and_dependency_preparation_precede_service_stop():
    stop = _position('systemctl stop "$SERVICE_NAME"')

    assert _position('python3 "$SRC_DIR/backend/backup_database.py"') < stop
    assert _position('REUSE_EXISTING_VENV=0') < stop
    assert _position('python3 -m venv "$STAGED_VENV"') < stop
    assert stop < _position("rsync -a --delete")


def test_deploy_uses_migration_plan_instead_of_unconditional_aggregate_rebuild():
    assert 'REBUILD_AGGREGATES="${REBUILD_AGGREGATES:-auto}"' in DEPLOY_SCRIPT
    assert 'deployment_plan.py" snapshot' in DEPLOY_SCRIPT
    assert 'deployment_plan.py" plan' in DEPLOY_SCRIPT
    assert 'if [ "$SHOULD_REBUILD_FROM_EXCEL" = "1" ]' in DEPLOY_SCRIPT
    assert 'elif [ "$SHOULD_REBUILD_AGGREGATES" = "1" ]' in DEPLOY_SCRIPT
    assert "跳过耗时的全量聚合重建" in DEPLOY_SCRIPT


def test_deploy_retires_market_triggers_and_services_after_main_service_is_healthy():
    restart = _position('systemctl restart "$SERVICE_NAME"')
    health = _position('urlopen("http://127.0.0.1:45679/api/health"')
    triggers = _position('for unit in market-analysis.timer market-analysis-manual.path; do')
    trigger_services = _position('for unit in market-analysis-scheduled.service market-analysis-manual.service; do')
    research_service = _position('systemctl disable --now market-analysis.service')
    mark_healthy = _position('--state healthy')

    assert restart < health < triggers < trigger_services < research_service < mark_healthy
    assert 'systemctl disable --now "$unit"' in DEPLOY_SCRIPT
    assert 'systemctl stop "$unit"' in DEPLOY_SCRIPT
    assert 'install-market-analysis.sh' not in DEPLOY_SCRIPT
    assert 'systemctl reload nginx' in DEPLOY_SCRIPT
    assert 'systemctl restart nginx' not in DEPLOY_SCRIPT


def test_service_uses_python_module_after_candidate_venv_is_moved():
    unit = (ROOT / "deploy" / "systemd.service").read_text(encoding="utf-8")
    assert "venv/bin/python -m uvicorn main:app" in unit
    assert "venv/bin/uvicorn" not in unit


def test_scoped_customer_rebuild_keeps_migration_gate_and_write_lock():
    aggregate_branch = DEPLOY_SCRIPT.index('elif [ "$SHOULD_REBUILD_AGGREGATES" = "1" ]')
    scope = DEPLOY_SCRIPT.index('case "$REBUILD_SCOPE" in')
    customer = DEPLOY_SCRIPT.index('"$APP_DIR/backend/rebuild_customer_facts.py"')
    full = DEPLOY_SCRIPT.index('"$APP_DIR/backend/rebuild_aggregates_from_raw_tables.py"')
    assert aggregate_branch < scope < customer < full
    assert '--format scope' in DEPLOY_SCRIPT
    assert 'BUSINESS_ANALYSIS_LOCK="$DEPLOY_REBUILD_LOCK" "$APP_DIR/backend/venv/bin/python" "$APP_DIR/backend/rebuild_customer_facts.py"' in DEPLOY_SCRIPT
