# syntax=docker/dockerfile:1
FROM python:3.12-slim-bookworm
WORKDIR /opt/worker
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PYTHONNOUSERSITE=1 \
    PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1 OPENBLAS_NUM_THREADS=1
COPY requirements.txt ./
# Verify the two primary wheels first. Resolve their dependencies at build time.
RUN python -m pip download --only-binary=:all: --no-deps --require-hashes -r requirements.txt -d /tmp/wheels \
    && python -m pip install --only-binary=:all: /tmp/wheels/*.whl \
    && python -m pip check \
    && python -m pip freeze --all > /opt/worker/installed.txt
COPY --chmod=0444 agent.py sdk_probe.py ./
USER 65532:65532
RUN --network=none python -B sdk_probe.py
CMD ["python", "-B", "agent.py"]
