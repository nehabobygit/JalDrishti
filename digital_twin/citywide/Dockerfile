FROM jaldrishti-twin:py312-amd64
COPY citywide/requirements.txt /tmp/citywide-requirements.txt
RUN /opt/twin/bin/pip install --no-cache-dir --no-compile --timeout 90 -r /tmp/citywide-requirements.txt
