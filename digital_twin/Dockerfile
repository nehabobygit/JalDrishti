FROM python:3.12.10-slim
ENV PIP_DISABLE_PIP_VERSION_CHECK=1 PYTHONDONTWRITEBYTECODE=1 OPENBLAS_NUM_THREADS=1
COPY requirements.txt /tmp/requirements.txt
RUN python -m venv --without-pip /opt/twin \
    && python -m pip --python /opt/twin/bin/python install --no-compile --no-cache-dir --timeout 90 pip -r /tmp/requirements.txt
ENV PATH=/opt/twin/bin:$PATH
WORKDIR /workspace
