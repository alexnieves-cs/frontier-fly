# What a blind test entry runs in (docs/BLIND_TEST.md): Node.js, Python with numpy, gymnasium and ONNX Runtime, and
# the small host that answers the simulator. It holds no hidden building and no key. The runner starts
# one container per flight, with no network, a read-only disk and no privileges (scripts/blind/container.ts).
#
#   npm run blind -- image
ARG NODE_IMAGE=node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
FROM ${NODE_IMAGE}
# Python for pilot.py entries; requirements.txt says what they may import.
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pip && rm -rf /var/lib/apt/lists/*
COPY requirements.txt /opt/blind/requirements.txt
RUN python3 -m pip install --no-cache-dir --break-system-packages --only-binary=:all: -r /opt/blind/requirements.txt
COPY host.mjs run.sh /opt/blind/
COPY python /opt/blind/python
USER 65534:65534
WORKDIR /entry
ENV HOME=/tmp PYTHONDONTWRITEBYTECODE=1 OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1
ENTRYPOINT ["sh", "/opt/blind/run.sh"]
